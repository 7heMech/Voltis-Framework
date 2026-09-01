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
    });
}
