import { describe, expect } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";

/**
 * The minimal test-registration shape both suites can supply: the
 * plain `test` for the fake run, or a gated `test.skipIf(...)` for the
 * live run. Kept structural (rather than `typeof test`) because the
 * gated form does not carry the full bun-test method surface.
 */
export type ContractTestFunction = (label: string, runCase: () => Promise<void>) => void;

export type DriverConnectionContractContext = {
    /** Names the implementation under contract in the describe block. */
    readonly describeLabel: string;

    readonly test: ContractTestFunction;

    /** A fresh, healthy connection. Each case closes what it opens. */
    openConnection(): Promise<DriverConnection>;

    /**
     * Induce death from outside the connection — `simulateDeath` on
     * the fake, a server-side backend termination on the live driver.
     * The contract owns waiting for the death to be observed.
     */
    killConnection(connection: DriverConnection): Promise<void>;

    /** A statement guaranteed to fail as a QUERY-class error, never a connection-class one. */
    failingStatement(): CompiledStatement;

    /** A statement guaranteed to resolve exactly one row, and that row. */
    rowReturningProbe(): { statement: CompiledStatement; expectedFirstRow: DatabaseRow };

    /** A statement guaranteed to match zero rows — `rows: []`, `affectedCount: 0`. */
    zeroRowStatement(): CompiledStatement;

    /** A statement whose class reports no count at all — `affectedCount: null`. */
    countlessStatement(): CompiledStatement;

    /** Multi-statement text for the simple-protocol surface. */
    multiStatementRawSql(): string;

    /**
     * Stacked multi-statement text for `execute()` — the
     * single-statement surface must REJECT it as a query-class
     * failure (the pinned extended protocol's guarantee), leaving
     * the connection alive.
     */
    stackedStatementProbe(): CompiledStatement;

    /**
     * A single row-returning statement carrying a trailing semicolon —
     * legitimate under the pinned extended protocol, and the row it
     * resolves. Only genuine stacking is refused; a content-free tail
     * is not stacking.
     */
    trailingSemicolonRowProbe(): { statement: CompiledStatement; expectedFirstRow: DatabaseRow };

    /**
     * A statement that echoes its FIRST bound parameter back as a
     * single column — `select $1::text as echoed` on the live driver,
     * a parameter-echo script on the fake. The single most
     * security-relevant behaviour above the driver: bound values must
     * travel as DATA, and the fake must genuinely read
     * `statement.parameters` to pass.
     */
    parameterEchoStatement(value: string): CompiledStatement;

    /**
     * A statement whose projection order object-key enumeration would
     * REORDER (integer-like names), with the order the driver must
     * report — the metadata the single-value reads depend on.
     */
    columnOrderProbe(): { statement: CompiledStatement; expectedColumnNames: readonly string[] };

    /**
     * A statement resolving several rows for the CURSOR path, with the
     * rows in the order the server produces them and the batch size to
     * open with. `rows.length` must be a whole number of batches
     * greater than one, so batching, exhaustion and ordering are all
     * observable.
     */
    cursorProbe(): {
        statement: CompiledStatement;
        batchSize: number;
        expectedRows: readonly DatabaseRow[];
        expectedColumnNames: readonly string[];
    };

    /**
     * A statement whose FIRST cursor read fails as a QUERY-class error
     * — the class that says nothing about the connection's health, so
     * the connection stays usable afterwards.
     */
    failingCursorStatement(): CompiledStatement;

    /**
     * A statement whose rows begin arriving and then fail PART WAY
     * THROUGH — a row-level server error. The batch size must be small
     * enough that at least one whole batch lands before the failure.
     */
    midStreamFailingCursorProbe(): { statement: CompiledStatement; batchSize: number };
};

/** How long a case will poll for an induced death to be observed. */
const DEATH_OBSERVATION_BUDGET_MS = 3_000;

/** How long a case lets things settle before asserting nothing (more) happened. */
const QUIET_SETTLE_MS = 100;

type DeathRecord = {
    readonly notifications: DatabaseError[];
};

function recordDeaths(connection: DriverConnection): DeathRecord
{
    const record: DeathRecord = { notifications: [] };

    connection.onDeath((error) =>
    {
        record.notifications.push(error);
    });

    return record;
}

async function waitUntil(hasHappened: () => boolean, description: string): Promise<void>
{
    const deadline = performance.now() + DEATH_OBSERVATION_BUDGET_MS;

    while (performance.now() < deadline)
    {
        if (hasHappened())
        {
            return;
        }

        await Bun.sleep(10);
    }

    throw new Error(`Timed out waiting until ${description}.`);
}

async function withOpenConnection(
    context: DriverConnectionContractContext,
    useConnection: (connection: DriverConnection) => Promise<void>
): Promise<void>
{
    const connection = await context.openConnection();

    try
    {
        await useConnection(connection);
    }
    finally
    {
        // Settle-safe on every state per the contract itself, so the
        // cleanup path needs no state awareness.
        await connection.close();
    }
}

async function captureRejection(consume: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await consume();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("Expected the call to reject, but it resolved.");
}

/**
 * The behavioural contract of `DriverConnection`, runnable against
 * ANY implementation — the fake in the fast suite and the real
 * Postgres driver in the live tier run this SAME case list, which is
 * the fidelity guarantee that makes every fake-based test above the
 * driver trustworthy.
 *
 * Boundary rule for growing this list: an assertion that mentions an
 * SQLSTATE, a `pg_*` catalogue, or SQL-text semantics is NOT contract
 * material — it belongs to the Postgres-specific live files or the
 * fake's own pins.
 */
export function runDriverConnectionContract(context: DriverConnectionContractContext): void
{
    describe(context.describeLabel, () =>
    {
        context.test("execute() resolves the rows and the server-reported count for a row-returning statement", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.rowReturningProbe();
                const result = await connection.execute(probe.statement);

                expect(result.rows).toHaveLength(1);
                expect(result.rows[0]).toEqual(probe.expectedFirstRow);
                expect(result.affectedCount).toBe(1);
            });
        });

        context.test("zero matched rows report the genuine number zero — never null", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const result = await connection.execute(context.zeroRowStatement());

                expect(result.rows).toEqual([]);
                expect(result.affectedCount).toBe(0);
            });
        });

        context.test("a statement class with no count reports affectedCount null — absence never collapses to zero", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const result = await connection.execute(context.countlessStatement());

                expect(result.affectedCount).toBe(null);
            });
        });

        context.test("executeRaw() accepts multi-statement text and resolves", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                await expect(connection.executeRaw(context.multiStatementRawSql())).resolves.toBeUndefined();
            });
        });

        context.test("execute() is single-statement — stacked text rejects as a query-class failure and the connection survives", async () =>
        {
            // The pinned extended protocol's guarantee: a userland
            // string-splicing mistake can never escalate to stacked
            // statements through the verbs, and the rejection is a
            // recoverable query failure, not a dead connection.
            await withOpenConnection(context, async (connection) =>
            {
                const reason = await captureRejection(() => connection.execute(context.stackedStatementProbe()));

                expect(reason).toBeInstanceOf(QueryExecutionError);

                const probe = context.rowReturningProbe();
                const afterRejection = await connection.execute(probe.statement);

                expect(afterRejection.rows[0]).toEqual(probe.expectedFirstRow);
            });
        });

        context.test("a trailing semicolon is NOT stacking — the single statement executes normally", async () =>
        {
            // The one legitimate shape near the stacking rejection:
            // a content-free tail after the final semicolon must never
            // be refused as a second statement.
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.trailingSemicolonRowProbe();
                const result = await connection.execute(probe.statement);

                expect(result.rows).toHaveLength(1);
                expect(result.rows[0]).toEqual(probe.expectedFirstRow);
            });
        });

        context.test("ping() resolves on a healthy connection", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                await expect(connection.ping()).resolves.toBeUndefined();
            });
        });

        context.test("a query-class failure rejects as QueryExecutionError inside the DatabaseError family", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const reason = await captureRejection(() => connection.execute(context.failingStatement()));

                expect(reason).toBeInstanceOf(QueryExecutionError);
                expect(reason).toBeInstanceOf(DatabaseError);
            });
        });

        context.test("a query-class failure leaves the connection alive — it still executes and pings", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                await captureRejection(() => connection.execute(context.failingStatement()));

                const probe = context.rowReturningProbe();
                const afterFailure = await connection.execute(probe.statement);

                expect(afterFailure.rows[0]).toEqual(probe.expectedFirstRow);
                await expect(connection.ping()).resolves.toBeUndefined();
            });
        });

        context.test("death fires every pre-registered listener exactly once, all with the same DatabaseError", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const firstRecord = recordDeaths(connection);
                const secondRecord = recordDeaths(connection);

                await context.killConnection(connection);
                await waitUntil(
                    () => firstRecord.notifications.length > 0 && secondRecord.notifications.length > 0,
                    "both death listeners have been notified"
                );

                // A quiet settle proves "exactly once": the transport
                // may surface several underlying events (an error AND
                // a close), and all of them must funnel into the one
                // announcement.
                await Bun.sleep(QUIET_SETTLE_MS);

                expect(firstRecord.notifications).toHaveLength(1);
                expect(secondRecord.notifications).toHaveLength(1);
                expect(firstRecord.notifications[0]).toBeInstanceOf(DatabaseError);
                expect(secondRecord.notifications[0]).toBe(firstRecord.notifications[0]);
            });
        });

        context.test("a listener registered after death is invoked immediately, with the announced error", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const earlyRecord = recordDeaths(connection);

                await context.killConnection(connection);
                await waitUntil(() => earlyRecord.notifications.length > 0, "the death has been announced");

                const lateNotifications: DatabaseError[] = [];
                connection.onDeath((error) =>
                {
                    lateNotifications.push(error);
                });

                // No awaiting between registration and these
                // assertions: "immediately" means synchronously upon
                // registration.
                expect(lateNotifications).toHaveLength(1);
                expect(lateNotifications[0]).toBe(earlyRecord.notifications[0]);
            });
        });

        context.test("a dead connection stays dead — execute rejects ConnectionLostError, repeatedly, with no reconnect", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const record = recordDeaths(connection);

                await context.killConnection(connection);
                await waitUntil(() => record.notifications.length > 0, "the death has been announced");

                const probe = context.rowReturningProbe();
                const firstReason = await captureRejection(() => connection.execute(probe.statement));
                const secondReason = await captureRejection(() => connection.execute(probe.statement));

                expect(firstReason).toBeInstanceOf(ConnectionLostError);
                expect(secondReason).toBeInstanceOf(ConnectionLostError);
            });
        });

        context.test("ping() rejects on a dead connection", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const record = recordDeaths(connection);

                await context.killConnection(connection);
                await waitUntil(() => record.notifications.length > 0, "the death has been announced");

                const reason = await captureRejection(() => connection.ping());

                expect(reason).toBeInstanceOf(DatabaseError);
            });
        });

        context.test("close() settles safely on a dead connection", async () =>
        {
            const connection = await context.openConnection();
            const record = recordDeaths(connection);

            await context.killConnection(connection);
            await waitUntil(() => record.notifications.length > 0, "the death has been announced");

            await expect(connection.close()).resolves.toBeUndefined();
        });

        context.test("a deliberate close announces NO death — teardown is not a failure", async () =>
        {
            const connection = await context.openConnection();
            const record = recordDeaths(connection);

            await connection.close();
            await Bun.sleep(QUIET_SETTLE_MS);

            expect(record.notifications).toEqual([]);
        });

        context.test("close() is idempotent — a second close settles", async () =>
        {
            const connection = await context.openConnection();

            await connection.close();
            await expect(connection.close()).resolves.toBeUndefined();
        });

        context.test("a deliberately closed connection refuses further work as ConnectionLostError", async () =>
        {
            const connection = await context.openConnection();

            await connection.close();

            const reason = await captureRejection(() => connection.execute(context.rowReturningProbe().statement));

            expect(reason).toBeInstanceOf(ConnectionLostError);
        });

        context.test("resetSession() resolves on a healthy connection, which stays fully usable after it", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                await expect(connection.resetSession()).resolves.toBeUndefined();

                const probe = context.rowReturningProbe();
                const result = await connection.execute(probe.statement);

                expect(result.rows.at(0)).toEqual(probe.expectedFirstRow);
            });
        });

        context.test("resetSession() rejects on a deliberately closed connection — an unresettable session is never reusable", async () =>
        {
            const connection = await context.openConnection();

            await connection.close();

            const reason = await captureRejection(() => connection.resetSession());

            expect(reason).toBeInstanceOf(DatabaseError);
        });

        context.test("resetSession() rejects on a dead connection", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const record = recordDeaths(connection);

                await context.killConnection(connection);
                await waitUntil(() => record.notifications.length > 0, "the death has been announced");

                const reason = await captureRejection(() => connection.resetSession());

                expect(reason).toBeInstanceOf(DatabaseError);
            });
        });

        context.test("a bound parameter round-trips byte-for-byte — SQL metacharacters travel as data, never as syntax", async () =>
        {
            // Read back through the result's OWN column metadata, so
            // the case also proves columnNames aligns with the row keys
            // on both implementations.
            const metacharacterValue = "'; drop table contract_probe; --";
            const connection = await context.openConnection();

            try
            {
                const result = await connection.execute(context.parameterEchoStatement(metacharacterValue));

                expect(result.rows).toHaveLength(1);
                expect(result.columnNames).toHaveLength(1);
                expect(result.rows[0][result.columnNames[0]]).toBe(metacharacterValue);
            }
            finally
            {
                await connection.close();
            }
        });

        context.test("columnNames reports the statement's OWN projection order — integer-like names object enumeration would reorder", async () =>
        {
            const { statement, expectedColumnNames } = context.columnOrderProbe();
            const connection = await context.openConnection();

            try
            {
                const result = await connection.execute(statement);

                expect(result.columnNames).toEqual(expectedColumnNames);
            }
            finally
            {
                await connection.close();
            }
        });

        context.test("a cursor serves its rows in order, in batches, with columnNames on every batch", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.cursorProbe();
                const cursor = await connection.openCursor(probe.statement, probe.batchSize);
                const servedRows: DatabaseRow[] = [];

                try
                {
                    for (;;)
                    {
                        const batch = await cursor.read();

                        // Metadata rides EVERY batch, not just the
                        // first: a consumer assembling rows batch by
                        // batch has nothing else to read the projection
                        // order from.
                        expect(batch.columnNames).toEqual(probe.expectedColumnNames);

                        if (batch.rows.length === 0)
                        {
                            break;
                        }

                        expect(batch.rows.length).toBeLessThanOrEqual(probe.batchSize);
                        servedRows.push(...batch.rows);
                    }
                }
                finally
                {
                    await cursor.close();
                }

                expect(servedRows).toEqual(probe.expectedRows as DatabaseRow[]);
            });
        });

        context.test("the connection is fully usable for ordinary statements once its cursor is exhausted and closed", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.cursorProbe();
                const cursor = await connection.openCursor(probe.statement, probe.expectedRows.length + 1);

                await cursor.read();
                await cursor.read();
                await cursor.close();

                const rowProbe = context.rowReturningProbe();

                expect((await connection.execute(rowProbe.statement)).rows.at(0)).toEqual(rowProbe.expectedFirstRow);
            });
        });

        context.test("a cursor closed part way through leaves the connection usable — the unread rows are simply abandoned", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.cursorProbe();
                const cursor = await connection.openCursor(probe.statement, probe.batchSize);

                await cursor.read();
                await cursor.close();

                const rowProbe = context.rowReturningProbe();

                expect((await connection.execute(rowProbe.statement)).rows.at(0)).toEqual(rowProbe.expectedFirstRow);
            });
        });

        context.test("a cursor's close() is idempotent, and a read after it answers the EMPTY batch rather than rejecting", async () =>
        {
            // A control statement may have closed the portal already,
            // so the pull that arrives afterwards must end the
            // iteration rather than blow up in the consumer's face.
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.cursorProbe();
                const cursor = await connection.openCursor(probe.statement, probe.batchSize);

                await cursor.close();
                await expect(cursor.close()).resolves.toBeUndefined();

                expect((await cursor.read()).rows).toEqual([]);
            });
        });

        context.test("a query-class failure surfaces from the FIRST read, the connection survives it, and the cursor still closes", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const cursor = await connection.openCursor(context.failingCursorStatement(), 10);
                const reason = await captureRejection(() => cursor.read());

                expect(reason).toBeInstanceOf(QueryExecutionError);
                expect(reason).not.toBeInstanceOf(ConnectionLostError);

                await expect(cursor.close()).resolves.toBeUndefined();

                const rowProbe = context.rowReturningProbe();

                expect((await connection.execute(rowProbe.statement)).rows.at(0)).toEqual(rowProbe.expectedFirstRow);
            });
        });

        context.test("a failure PART WAY THROUGH the rows keeps the rows already served and leaves the connection usable", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.midStreamFailingCursorProbe();
                const cursor = await connection.openCursor(probe.statement, probe.batchSize);
                let cleanBatchCount = 0;
                let readFailure: unknown = null;

                try
                {
                    for (;;)
                    {
                        const batch = await cursor.read();

                        if (batch.rows.length === 0)
                        {
                            break;
                        }

                        cleanBatchCount += 1;
                    }
                }
                catch (thrown)
                {
                    readFailure = thrown;
                }

                expect(cleanBatchCount).toBeGreaterThan(0);
                expect(readFailure).toBeInstanceOf(QueryExecutionError);
                expect(readFailure).not.toBeInstanceOf(ConnectionLostError);

                await expect(cursor.close()).resolves.toBeUndefined();

                const rowProbe = context.rowReturningProbe();

                expect((await connection.execute(rowProbe.statement)).rows.at(0)).toEqual(rowProbe.expectedFirstRow);
            });
        });

        context.test("a cursor on a connection that DIES rejects its read as ConnectionLostError, and its close still settles", async () =>
        {
            await withOpenConnection(context, async (connection) =>
            {
                const probe = context.cursorProbe();
                const record = recordDeaths(connection);
                const cursor = await connection.openCursor(probe.statement, probe.batchSize);

                await cursor.read();
                await context.killConnection(connection);
                await waitUntil(() => record.notifications.length > 0, "the death has been announced");

                expect(await captureRejection(() => cursor.read())).toBeInstanceOf(ConnectionLostError);

                // Settle-safe on a connection that is gone: a close that
                // waited on the backend would never return.
                await expect(cursor.close()).resolves.toBeUndefined();
            });
        });

        context.test("a deliberately closed connection refuses to open a cursor at all", async () =>
        {
            const connection = await context.openConnection();

            await connection.close();

            const reason = await captureRejection(() => connection.openCursor(context.cursorProbe().statement, 10));

            expect(reason).toBeInstanceOf(ConnectionLostError);
        });

        context.test("a bound parameter travels through the CURSOR path as data, exactly as through execute()", async () =>
        {
            const metacharacterValue = "'; drop table contract_probe; --";

            await withOpenConnection(context, async (connection) =>
            {
                const cursor = await connection.openCursor(context.parameterEchoStatement(metacharacterValue), 10);

                try
                {
                    const batch = await cursor.read();

                    expect(batch.rows).toHaveLength(1);
                    expect(batch.rows[0][batch.columnNames[0]]).toBe(metacharacterValue);
                }
                finally
                {
                    await cursor.close();
                }
            });
        });

        context.test("a cursor batch reports the statement's OWN projection order", async () =>
        {
            const { statement, expectedColumnNames } = context.columnOrderProbe();

            await withOpenConnection(context, async (connection) =>
            {
                const cursor = await connection.openCursor(statement, 10);

                try
                {
                    expect((await cursor.read()).columnNames).toEqual(expectedColumnNames);
                }
                finally
                {
                    await cursor.close();
                }
            });
        });

        context.test("stacked text OPENS a cursor and fails from the first read — nothing is sent when the cursor is constructed", async () =>
        {
            // The single-statement rejection belongs to the server, and
            // the server has not seen the text until the portal is
            // executed. A driver that refused at the open would let
            // suites prove an unwind production never performs.
            await withOpenConnection(context, async (connection) =>
            {
                const cursor = await connection.openCursor(context.stackedStatementProbe(), 10);
                const reason = await captureRejection(() => cursor.read());

                expect(reason).toBeInstanceOf(QueryExecutionError);
                expect(reason).not.toBeInstanceOf(ConnectionLostError);

                await expect(cursor.close()).resolves.toBeUndefined();
            });
        });
    });
}