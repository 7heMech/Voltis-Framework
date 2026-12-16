import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { DeadlockDetectedError } from "#voltis/modules/Database/Errors/DeadlockDetectedError";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionScope } from "#voltis/modules/Database/Transactions/TransactionScope";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { db } from "#voltis/modules/Database/Helpers/db";
import { ensureTestLoggerBootstrapped, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitForValue, withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { resetGlobalDatabaseManager, setGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseTransaction } from "#voltis/modules/Database/Transactions/DatabaseTransaction";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";

/**
 * Transactions proven against a real PostgreSQL server: cross-session
 * visibility, transactional DDL, savepoint recovery from a real
 * constraint violation, `SET LOCAL` scoping on a pooled session, the
 * server enforcing read-only and lock/idle timeouts, a real deadlock
 * and a real SSI write-skew with `retries` recovering, a backend
 * killed mid-transaction, and hooks firing over a real commit; and the
 * savepoint-scope order with its rollback listeners, which must undo
 * in-memory state exactly as the server undid the work.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "transactions" });

/**
 * The declared table the unique-violation case writes through, so the
 * constraint it matches is the one the declaration names.
 */
const uniqueMembers = table("voltis_live_trx_unique_members", {
    id: idPrimaryKey(),
    email: text().unique(),
});

/** The unique constraint `uniqueMembers` declares over its email — a fixture mistake if absent. */
function declaredEmailConstraintName(): string
{
    const [emailConstraint] = uniqueMembers.$definition.uniqueConstraints;

    if (emailConstraint === undefined)
    {
        throw new Error("expected 'voltis_live_trx_unique_members' to declare a unique constraint over its email, but it declares none");
    }

    return emailConstraint.name;
}

/**
 * One framework connection over the suite database, shut down in
 * `finally` so no case leaves pools (and their real sockets) behind.
 * Each case passes a distinct applicationName so the server's own
 * view (`pg_stat_activity`) can be filtered to that case's backends.
 * The manager rides along for the cases that bind it to the global
 * slot and work through `db()`.
 */
async function withLiveConnection<ReturnType>(
    applicationName: string,
    work: (connection: DatabaseConnection, manager: DatabaseManager) => Promise<ReturnType>,
    entryOverrides: Partial<DatabaseConnectionConfig> = {}
): Promise<ReturnType>
{
    return withLiveManager(
        harness,
        { applicationName: applicationName, withEncryption: false, connectionOverrides: entryOverrides },
        work
    );
}

/** A raw driver session for the rival side of lock choreography. */
async function openRivalSession(applicationName: string): Promise<DriverConnection>
{
    return await harness.openConnection({ applicationName });
}

async function rivalExecute(rival: DriverConnection, sqlText: string, parameters: readonly (string | number)[] = []): Promise<void>
{
    await rival.execute({ text: sqlText, parameters });
}

/** The margin past `deadlock_timeout` that leaves the deadlock check itself time to finish. */
const DEADLOCK_CHECK_MARGIN_MS = 250;

/** The server's `deadlock_timeout`, in milliseconds. */
async function deadlockTimeoutMs(): Promise<number>
{
    const result = await harness.adminExecute(
        "select (extract(epoch from current_setting('deadlock_timeout')::interval) * 1000)::int as timeout_ms"
    );

    return Number(result.rows[0]?.["timeout_ms"]);
}

/** How long the application's backend has been blocked on a lock, in milliseconds, or `null` while it is not. */
async function lockWaitMsOf(applicationName: string): Promise<number | null>
{
    const result = await harness.adminExecute(
        "select (extract(epoch from clock_timestamp() - query_start) * 1000)::int as waited_ms from pg_stat_activity "
        + "where application_name = $1 and wait_event_type = 'Lock'",
        [applicationName]
    );
    const waitedMs = result.rows[0]?.["waited_ms"];

    return typeof waitedMs === "number" ? waitedMs : null;
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () => {
    resetGlobalDatabaseManager();
    await harness.stop();
});

describe("transactions against voltis_test", () => {
    describe("atomicity and visibility", () => {
        liveTest("a committed transaction is visible cross-session and a rolled-back one leaves nothing — the admin connection is the witness", async () => {
            await harness.adminExecuteRaw("create table voltis_live_trx_visibility (label text not null)");

            await withLiveConnection("voltis-live-trx-visibility", async (connection) =>
            {
                await connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert into voltis_live_trx_visibility (label) values ($1)", ["committed-row"]);
                });

                let discardedFailure: unknown = null;
                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        await transaction.insert("insert into voltis_live_trx_visibility (label) values ($1)", ["discarded-row"]);
                        throw new Error("roll the second transaction back");
                    });
                }
                catch (thrown)
                {
                    discardedFailure = thrown;
                }

                expect((discardedFailure as Error).message).toBe("roll the second transaction back");
            });

            const survivingRows = await harness.adminExecute("select label from voltis_live_trx_visibility order by label");
            expect(survivingRows.rows).toEqual([{ label: "committed-row" }]);
        });

        liveTest("transactional DDL rolls back with the span — the created table never existed", async () => {
            await withLiveConnection("voltis-live-trx-ddl", async (connection) =>
            {
                let observedFailure: unknown = null;
                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        await transaction.statement("create table voltis_live_trx_ddl (id int)");
                        await transaction.insert("insert into voltis_live_trx_ddl (id) values (1)");
                        throw new Error("discard the DDL");
                    });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect((observedFailure as Error).message).toBe("discard the DDL");
            });

            const tableLookup = await harness.adminExecute("select to_regclass($1) as table_oid", [`${harness.schemaName}.voltis_live_trx_ddl`]);
            expect(tableLookup.rows[0]?.["table_oid"]).toBeNull();
        });

        liveTest("savepoint recovery after a real 23505 — the scope's failure is discarded and the outer transaction commits exactly its own rows", async () => {
            await harness.adminExecuteRaw("create table voltis_live_trx_savepoint (label text unique)");

            await withLiveConnection("voltis-live-trx-savepoint", async (connection) =>
            {
                await connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert into voltis_live_trx_savepoint (label) values ($1)", ["kept-first"]);

                    let scopeFailure: unknown = null;
                    try
                    {
                        await transaction.savepoint(async () =>
                        {
                            await transaction.insert("insert into voltis_live_trx_savepoint (label) values ($1)", ["kept-first"]);
                        });
                    }
                    catch (thrown)
                    {
                        scopeFailure = thrown;
                    }

                    // The server's own duplicate-key error came back out
                    // of the scope, and Postgres's recovery restored the
                    // transaction to health.
                    expect(scopeFailure).toBeInstanceOf(QueryExecutionError);
                    expect((scopeFailure as QueryExecutionError).sqlState).toBe("23505");

                    await transaction.insert("insert into voltis_live_trx_savepoint (label) values ($1)", ["kept-second"]);
                });
            });

            const survivingRows = await harness.adminExecute("select label from voltis_live_trx_savepoint order by label");
            expect(survivingRows.rows).toEqual([{ label: "kept-first" }, { label: "kept-second" }]);
        });

        liveTest("a duplicate insert inside savepoint() is caught OUTSIDE the scope as UniqueViolationError naming the declared constraint — the transaction carries on and commits", async () => {
            // The savepoint form of turning a write that lost the race to
            // a duplicate into the unique() rule's field error (a 422):
            // the insert that can collide runs in a savepoint, so its
            // failure rolls back to the savepoint instead of dooming the
            // transaction, and the caller matches the error by the
            // constraint the declaration names.
            await harness.adminExecuteRaw(`
                create table voltis_live_trx_unique_members (
                    id bigint generated always as identity primary key,
                    email text not null unique
                );
                insert into voltis_live_trx_unique_members (email) values ('taken@example.com');
            `);

            const scopeFailure = await withLiveConnection("voltis-live-trx-unique", async (_connection, manager) =>
            {
                setGlobalDatabaseManager(manager);

                try
                {
                    return await db().transaction(async (transaction) =>
                    {
                        await transaction.insert(uniqueMembers).values({ email: "first@example.com" }).execute();

                        let caughtOutsideTheScope: unknown = null;
                        try
                        {
                            await transaction.savepoint(async () =>
                            {
                                await transaction.insert(uniqueMembers).values({ email: "taken@example.com" }).execute();
                            });
                        }
                        catch (thrown)
                        {
                            caughtOutsideTheScope = thrown;
                        }

                        // A statement after the scope succeeds: the
                        // transaction is healthy again.
                        await transaction.insert(uniqueMembers).values({ email: "after@example.com" }).execute();

                        return caughtOutsideTheScope;
                    });
                }
                finally
                {
                    resetGlobalDatabaseManager();
                }
            });

            expect(scopeFailure).toBeInstanceOf(UniqueViolationError);
            expect((scopeFailure as UniqueViolationError).code).toBe("database-unique-violation");
            expect((scopeFailure as UniqueViolationError).sqlState).toBe("23505");
            expect((scopeFailure as UniqueViolationError).constraintName).toBe(declaredEmailConstraintName());

            // Committed: the rows around the scope survive, the duplicate
            // never landed.
            const committedRows = await harness.adminExecute("select email from voltis_live_trx_unique_members order by id");
            expect(committedRows.rows).toEqual([
                { email: "taken@example.com" },
                { email: "first@example.com" },
                { email: "after@example.com" },
            ]);
        });

        liveTest("swallowing a real failure aborts the transaction — the next statement throws the typed error carrying the server's 23505", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_aborted (label text unique); insert into voltis_live_trx_aborted values ('seed');"
            );

            await withLiveConnection("voltis-live-trx-aborted", async (connection) =>
            {
                let observedFailure: unknown = null;
                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        try
                        {
                            await transaction.insert("insert into voltis_live_trx_aborted (label) values ($1)", ["seed"]);
                        }
                        catch
                        {
                            // The classic "log it and carry on" mistake,
                            // demonstrated deliberately.
                        }

                        await transaction.insert("insert into voltis_live_trx_aborted (label) values ($1)", ["after-the-abort"]);
                    });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(TransactionAbortedError);
                expect(((observedFailure as TransactionAbortedError).cause as QueryExecutionError).sqlState).toBe("23505");
            });

            const survivingRows = await harness.adminExecute("select label from voltis_live_trx_aborted");
            expect(survivingRows.rows).toEqual([{ label: "seed" }]);
        });

        liveTest("swallow-and-RETURN never reaches COMMIT — the guard preempts Postgres's silent rollback and the caller hears the typed error", async () => {
            // Regression: Postgres answers COMMIT inside an aborted
            // transaction with a silent ROLLBACK and NO error — the one
            // server behaviour that made an unguarded commit path
            // report "committed" (and fire afterCommit hooks) for work
            // the server discarded. The guard must refuse before the
            // wire ever sees COMMIT.
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_swallow (label text unique); " +
                "insert into voltis_live_trx_swallow values ('seed');"
            );

            await withLiveConnection("voltis-live-trx-swallow", async (connection) =>
            {
                const hookRuns: string[] = [];

                let observedFailure: unknown = null;
                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        transaction.afterCommit(() => { hookRuns.push("afterCommit"); });
                        transaction.afterRollback(() => { hookRuns.push("afterRollback"); });

                        try
                        {
                            await transaction.insert("insert into voltis_live_trx_swallow (label) values ($1)", ["seed"]);
                        }
                        catch
                        {
                            // Swallowed deliberately — then RETURN with
                            // no further statement.
                        }
                    });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(TransactionAbortedError);
                expect(((observedFailure as TransactionAbortedError).cause as QueryExecutionError).sqlState).toBe("23505");
                expect(hookRuns).toEqual(["afterRollback"]);
            });

            const survivingRows = await harness.adminExecute("select label from voltis_live_trx_swallow");
            expect(survivingRows.rows).toEqual([{ label: "seed" }]);
        });

        liveTest("an abort landing while COMMIT waits in the queue settles as rolled back on the real server — work before it vanishes whole", async () => {
            // The concurrent flavour of the swallow case above: the
            // failing statement is fired WITHOUT await (the losing arm
            // of a Promise.race), so it is typically still queued —
            // and the transaction not yet aborted — when the callback
            // returns. The terminal link's own re-check must stop the
            // COMMIT there; if the round trip happens to finish first,
            // the synchronous guard stops it instead. Either way the
            // server must end up with NOTHING committed.
            await harness.adminExecuteRaw("create table voltis_live_trx_raced (label text)");

            await withLiveConnection("voltis-live-trx-raced", async (connection) =>
            {
                const hookRuns: string[] = [];
                let abandonedOutcome: Promise<unknown> | null = null;

                let observedFailure: unknown = null;
                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        transaction.afterCommit(() => { hookRuns.push("afterCommit"); });
                        transaction.afterRollback(() => { hookRuns.push("afterRollback"); });

                        await transaction.insert("insert into voltis_live_trx_raced (label) values ($1)", ["doomed work"]);

                        // Fired, not awaited — both settle arms are
                        // handled so the rejection stays owned by this
                        // test.
                        abandonedOutcome = transaction
                            .select("select 1 / 0")
                            .then(() => null, (reason: unknown) => reason);
                    });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(TransactionAbortedError);
                expect(((observedFailure as TransactionAbortedError).cause as QueryExecutionError).sqlState).toBe("22012");
                expect(await abandonedOutcome).toBeInstanceOf(QueryExecutionError);
                expect(hookRuns).toEqual(["afterRollback"]);
            });

            // The insert before the race left nothing — the server
            // never saw a COMMIT it could honour.
            const survivingRows = await harness.adminExecute("select label from voltis_live_trx_raced");
            expect(survivingRows.rows).toEqual([]);
        });

        liveTest("three savepoint depths with mixed outcomes over real data — Postgres delivers exactly the layered partial rollbacks the scopes declared", async () => {
            await harness.adminExecuteRaw("create table voltis_live_trx_nested (label text unique)");

            await withLiveConnection("voltis-live-trx-nested", async (connection) =>
            {
                await connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["outer"]);

                    // Branch one: three deep, with the deepest scope
                    // dying on a REAL duplicate key and everything above
                    // it recovering and keeping its own work.
                    await transaction.savepoint(async () =>
                    {
                        await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["kept-depth-one"]);

                        await transaction.savepoint(async () =>
                        {
                            await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["kept-depth-two"]);

                            let deepestFailure: unknown = null;
                            try
                            {
                                await transaction.savepoint(async () =>
                                {
                                    await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["kept-depth-two"]);
                                });
                            }
                            catch (thrown)
                            {
                                deepestFailure = thrown;
                            }

                            expect(deepestFailure).toBeInstanceOf(QueryExecutionError);
                            expect((deepestFailure as QueryExecutionError).sqlState).toBe("23505");

                            await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["after-recovery"]);
                        });
                    });

                    // Branch two: a whole scope discarded — BOTH of its
                    // inserts must vanish together.
                    let doomedBranchFailure: unknown = null;
                    try
                    {
                        await transaction.savepoint(async () =>
                        {
                            await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["doomed-branch-a"]);
                            await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["doomed-branch-b"]);
                            throw new Error("discard this whole branch");
                        });
                    }
                    catch (thrown)
                    {
                        doomedBranchFailure = thrown;
                    }

                    expect((doomedBranchFailure as Error).message).toBe("discard this whole branch");

                    await transaction.insert("insert into voltis_live_trx_nested (label) values ($1)", ["outer-final"]);
                });
            });

            // The survivor set IS the assertion: every kept depth, both
            // outer rows, and neither doomed-branch row.
            const survivingRows = await harness.adminExecute("select label from voltis_live_trx_nested order by label");
            expect(survivingRows.rows).toEqual([
                { label: "after-recovery" },
                { label: "kept-depth-one" },
                { label: "kept-depth-two" },
                { label: "outer" },
                { label: "outer-final" },
            ]);
        });
    });

    describe("session modes on a pooled connection", () => {
        liveTest("the timeouts are SET LOCAL — visible inside the span, gone on the SAME pooled session after it", async () => {
            await withLiveConnection("voltis-live-trx-setlocal", async (connection) =>
            {
                const insideView = await connection.transaction(async (transaction) =>
                {
                    return {
                        backendPid: await transaction.scalar<number>("select pg_backend_pid()"),
                        statementTimeout: await transaction.scalar<string>("select current_setting('statement_timeout')"),
                    };
                }, { statementTimeoutMs: 5_000 });

                const afterPid = await connection.scalar<number>("select pg_backend_pid()");
                const afterTimeout = await connection.scalar<string>("select current_setting('statement_timeout')");

                // Same backend both times (max 1 pins the pool to one
                // session) — so the revert is LOCAL scoping, not a
                // different connection.
                expect(afterPid).toBe(insideView.backendPid);
                expect(insideView.statementTimeout).toBe("5s");
                expect(afterTimeout).toBe("0");
            }, { pool: { max: 1 } });
        });

        liveTest("readOnly is server-enforced — a write inside the span fails with the server's own 25006", async () => {
            await harness.adminExecuteRaw("create table voltis_live_trx_readonly (id int)");

            await withLiveConnection("voltis-live-trx-readonly", async (connection) =>
            {
                let observedFailure: unknown = null;
                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        await transaction.insert("insert into voltis_live_trx_readonly (id) values (1)");
                    }, { readOnly: true });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(QueryExecutionError);
                expect((observedFailure as QueryExecutionError).sqlState).toBe("25006");
            });

            const rowCount = await harness.adminExecute("select count(*) as row_count from voltis_live_trx_readonly");
            expect(Number(rowCount.rows[0]?.["row_count"])).toBe(0);
        });

        liveTest("the full deferrable serialisable read-only BEGIN is accepted and every mode is live in the session", async () => {
            await withLiveConnection("voltis-live-trx-deferrable", async (connection) =>
            {
                const sessionModes = await connection.transaction(async (transaction) =>
                {
                    return {
                        isolation: await transaction.scalar<string>("select current_setting('transaction_isolation')"),
                        readOnly: await transaction.scalar<string>("select current_setting('transaction_read_only')"),
                        deferrable: await transaction.scalar<string>("select current_setting('transaction_deferrable')"),
                    };
                }, { isolation: "serializable", readOnly: true, deferrable: true });

                expect(sessionModes).toEqual({ isolation: "serializable", readOnly: "on", deferrable: "on" });
            });
        });

        liveTest("lockTimeoutMs is enforced by the server — a held lock times out at 55P03, which never retries", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_locktimeout (id int primary key, value int); " +
                "insert into voltis_live_trx_locktimeout values (1, 0);"
            );
            const rival = await openRivalSession("voltis-live-trx-locktimeout-rival");

            try
            {
                await rivalExecute(rival, "begin");
                await rivalExecute(rival, "update voltis_live_trx_locktimeout set value = 100 where id = 1");

                let attemptCount = 0;
                let observedFailure: unknown = null;

                await withLiveConnection("voltis-live-trx-locktimeout", async (connection) =>
                {
                    try
                    {
                        await connection.transaction(async (transaction) =>
                        {
                            attemptCount += 1;
                            await transaction.update("update voltis_live_trx_locktimeout set value = 200 where id = 1");
                        }, { lockTimeoutMs: 300, retries: 2 });
                    }
                    catch (thrown)
                    {
                        observedFailure = thrown;
                    }
                });

                expect(observedFailure).toBeInstanceOf(QueryExecutionError);
                expect((observedFailure as QueryExecutionError).sqlState).toBe("55P03");
                // 55P03 is not a class-40: even with retries armed the
                // failure surfaces on the first attempt.
                expect(observedFailure).not.toBeInstanceOf(DeadlockDetectedError);
                expect(observedFailure).not.toBeInstanceOf(SerializationFailureError);
                expect(attemptCount).toBe(1);
            }
            finally
            {
                await rivalExecute(rival, "rollback");
                await rival.close();
            }

            const untouchedRow = await harness.adminExecute("select value from voltis_live_trx_locktimeout where id = 1");
            expect(untouchedRow.rows).toEqual([{ value: 0 }]);
        });

        liveTest("idleInTransactionTimeoutMs lets the server kill the idle span — FATAL 25P03 surfaces as connection loss and the pool heals", async () => {
            await harness.adminExecuteRaw("create table voltis_live_trx_idle (id int)");

            await withLiveConnection("voltis-live-trx-idle", async (connection) =>
            {
                let observedFailure: unknown = null;
                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        await transaction.insert("insert into voltis_live_trx_idle (id) values (1)");
                        // Idle past the 300ms allowance — the server
                        // terminates the backend with FATAL 25P03.
                        await Bun.sleep(900);
                        await transaction.select("select 1 as probe");
                    }, { idleInTransactionTimeoutMs: 300 });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(ConnectionLostError);

                // The pool heals: the corpse was evicted and fresh work
                // gets a live backend.
                expect(await connection.scalar<number>("select 41 + 1")).toBe(42);
                expect(connection.stats().write.evictedTotal).toBeGreaterThanOrEqual(1);
            });

            // The server rolled the killed span back — nothing persisted.
            const rowCount = await harness.adminExecute("select count(*) as row_count from voltis_live_trx_idle");
            expect(Number(rowCount.rows[0]?.["row_count"])).toBe(0);
        }, 10_000);
    });

    describe("class-40 failures and retry recovery", () => {
        liveTest("a real deadlock: the victim's statement throws DeadlockDetectedError and retries recover on the second attempt", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_deadlock (id int primary key, holder text); " +
                "insert into voltis_live_trx_deadlock values (1, 'nobody'), (2, 'nobody');"
            );
            const rival = await openRivalSession("voltis-live-trx-deadlock-rival");
            const deadlockCheckMs = await deadlockTimeoutMs();

            try
            {
                await rivalExecute(rival, "begin");
                await rivalExecute(rival, "update voltis_live_trx_deadlock set holder = 'rival' where id = 1");

                let attemptCount = 0;
                let firstAttemptFailure: unknown = null;
                const rivalWork: { secondLock: Promise<"resolved"> | null } = { secondLock: null };

                // Postgres checks a lock wait for a deadlock once,
                // deadlock_timeout after the wait begins, and aborts the
                // waiter whose check finds the cycle. So the rival blocks
                // first, on row 2, and the case waits until that one
                // check has passed and found no cycle; only then does the
                // framework's statement close the cycle by reaching for
                // row 1, and its own check, a deadlock_timeout later, is
                // the one that finds it. Its abort releases row 2, the
                // rival takes it and commits, and the retry runs once the
                // rival is done.
                let victimOutcome: unknown = null;
                try
                {
                    await withLiveConnection("voltis-live-trx-deadlock", async (connection) =>
                    {
                        await connection.transaction(async (transaction) =>
                        {
                            attemptCount += 1;
                            await transaction.update("update voltis_live_trx_deadlock set holder = 'victim' where id = 2");

                            if (attemptCount === 1)
                            {
                                rivalWork.secondLock = (async (): Promise<"resolved"> =>
                                {
                                    await rivalExecute(rival, "update voltis_live_trx_deadlock set holder = 'rival' where id = 2");
                                    await rivalExecute(rival, "commit");

                                    return "resolved";
                                })();

                                await waitForValue(
                                    () => lockWaitMsOf("voltis-live-trx-deadlock-rival"),
                                    (waitedMs) => waitedMs !== null && waitedMs > deadlockCheckMs + DEADLOCK_CHECK_MARGIN_MS,
                                    "the rival has waited past its one deadlock check",
                                    10_000
                                );
                            }

                            try
                            {
                                await transaction.update("update voltis_live_trx_deadlock set holder = 'victim' where id = 1");
                            }
                            catch (thrown)
                            {
                                if (firstAttemptFailure === null)
                                {
                                    firstAttemptFailure = thrown;
                                }

                                throw thrown;
                            }
                        }, { retries: 1 });
                    });
                }
                catch (thrown)
                {
                    victimOutcome = thrown;
                }

                // Observe the rival's outcome BEFORE judging the victim,
                // so a failed run never leaves the floating rival
                // promise unhandled.
                const rivalOutcome = rivalWork.secondLock === null
                    ? "the rival never reached for row 2"
                    : await rivalWork.secondLock.then(
                        (resolvedValue) => resolvedValue,
                        (rejection: unknown) => rejection
                    );

                expect(victimOutcome).toBeNull();
                expect(rivalOutcome).toBe("resolved");
                expect(attemptCount).toBe(2);
                expect(firstAttemptFailure).toBeInstanceOf(DeadlockDetectedError);
                expect((firstAttemptFailure as DeadlockDetectedError).sqlState).toBe("40P01");
            }
            finally
            {
                await rival.close();
            }

            // The surviving attempt owns both rows.
            const finalRows = await harness.adminExecute("select id, holder from voltis_live_trx_deadlock order by id");
            expect(finalRows.rows).toEqual([{ id: 1, holder: "victim" }, { id: 2, holder: "victim" }]);
        }, 20_000);

        liveTest("a real SSI write-skew surfaces at COMMIT as SerializationFailureError when the rival commits first", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_ssi (id int primary key, on_duty boolean); " +
                "insert into voltis_live_trx_ssi values (1, true), (2, true);"
            );
            const rival = await openRivalSession("voltis-live-trx-ssi-rival");

            try
            {
                await rivalExecute(rival, "begin isolation level serializable");
                await rivalExecute(rival, "select on_duty from voltis_live_trx_ssi where id = 2");
                await rivalExecute(rival, "update voltis_live_trx_ssi set on_duty = false where id = 1");

                let observedFailure: unknown = null;

                await withLiveConnection("voltis-live-trx-ssi", async (connection) =>
                {
                    try
                    {
                        await connection.transaction(async (transaction) =>
                        {
                            // The mirror of the rival: read ITS row,
                            // write OURS — the classic write-skew pair.
                            await transaction.select("select on_duty from voltis_live_trx_ssi where id = 1");
                            await transaction.update("update voltis_live_trx_ssi set on_duty = false where id = 2");

                            // The rival commits FIRST, so this span's
                            // COMMIT is the one that must fail.
                            await rivalExecute(rival, "commit");
                        }, { isolation: "serializable" });
                    }
                    catch (thrown)
                    {
                        observedFailure = thrown;
                    }
                });

                expect(observedFailure).toBeInstanceOf(SerializationFailureError);
                expect((observedFailure as SerializationFailureError).sqlState).toBe("40001");
            }
            finally
            {
                await rival.close();
            }

            // Only the rival's write survived — the framework span was
            // refused at commit and made nothing durable.
            const finalRows = await harness.adminExecute("select id, on_duty from voltis_live_trx_ssi order by id");
            expect(finalRows.rows).toEqual([{ id: 1, on_duty: false }, { id: 2, on_duty: true }]);
        }, 10_000);

        liveTest("retries recover a commit-time serialization failure — the second attempt sees the rival's world and commits", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_ssi_retry (id int primary key, on_duty boolean); " +
                "insert into voltis_live_trx_ssi_retry values (1, true), (2, true);"
            );
            const rival = await openRivalSession("voltis-live-trx-ssi-retry-rival");

            try
            {
                await rivalExecute(rival, "begin isolation level serializable");
                await rivalExecute(rival, "select on_duty from voltis_live_trx_ssi_retry where id = 2");
                await rivalExecute(rival, "update voltis_live_trx_ssi_retry set on_duty = false where id = 1");

                let attemptCount = 0;

                await withLiveConnection("voltis-live-trx-ssi-retry", async (connection) =>
                {
                    await connection.transaction(async (transaction) =>
                    {
                        attemptCount += 1;
                        await transaction.select("select on_duty from voltis_live_trx_ssi_retry where id = 1");
                        await transaction.update("update voltis_live_trx_ssi_retry set on_duty = false where id = 2");

                        if (attemptCount === 1)
                        {
                            await rivalExecute(rival, "commit");
                        }
                    }, { isolation: "serializable", retries: 1 });
                });

                expect(attemptCount).toBe(2);
            }
            finally
            {
                await rival.close();
            }

            // Both writes stand: the rival's, and the retried span's.
            const finalRows = await harness.adminExecute("select id, on_duty from voltis_live_trx_ssi_retry order by id");
            expect(finalRows.rows).toEqual([{ id: 1, on_duty: false }, { id: 2, on_duty: false }]);
        }, 10_000);

        liveTest("a composed span — hooks, a savepoint, and a batch — retried through a real serialization failure: attempt 1 vanishes whole and only attempt 2's hook fires", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_composed (id int primary key, label text); " +
                "insert into voltis_live_trx_composed values (1, 'rival-holds'), (2, 'victim-holds');"
            );
            const rival = await openRivalSession("voltis-live-trx-composed-rival");

            try
            {
                await rivalExecute(rival, "begin isolation level serializable");
                await rivalExecute(rival, "select label from voltis_live_trx_composed where id = 2");
                await rivalExecute(rival, "update voltis_live_trx_composed set label = 'rival-took-it' where id = 1");

                let attemptCount = 0;
                const hookRuns: string[] = [];

                await withLiveConnection("voltis-live-trx-composed", async (connection) =>
                {
                    await connection.transaction(async (transaction) =>
                    {
                        attemptCount += 1;
                        const registrationAttempt = attemptCount;

                        // Registered on EVERY attempt — the per-attempt
                        // queue discard means only the surviving
                        // attempt's registration may ever run.
                        transaction.afterCommit(() =>
                        {
                            hookRuns.push(`hook from attempt ${registrationAttempt}`);
                        });

                        // The rw-antidependency read of the rival's row.
                        await transaction.select("select label from voltis_live_trx_composed where id = 1");

                        await transaction.insert(
                            "insert into voltis_live_trx_composed (id, label) values (10, $1)",
                            [`direct-attempt-${registrationAttempt}`]
                        );

                        // The composed core: a batch inside a savepoint
                        // inside the retried span — the fake tier pins
                        // this sequence; here real Postgres re-runs it
                        // whole on attempt 2 with no duplicate-key debris
                        // from attempt 1.
                        await transaction.savepoint(async () =>
                        {
                            await transaction.batch([
                                ["update voltis_live_trx_composed set label = :label where id = 2", { label: `updated-attempt-${registrationAttempt}` }],
                                ["insert into voltis_live_trx_composed (id, label) values (11, :label)", { label: `batched-attempt-${registrationAttempt}` }],
                            ]);
                        });

                        // The rival commits FIRST, so attempt 1's COMMIT
                        // fails with the real 40001.
                        if (registrationAttempt === 1)
                        {
                            await rivalExecute(rival, "commit");
                        }
                    }, { isolation: "serializable", retries: 1 });
                });

                expect(attemptCount).toBe(2);
                expect(hookRuns).toEqual(["hook from attempt 2"]);
            }
            finally
            {
                await rival.close();
            }

            // Attempt 1 left NOTHING — every surviving row is the
            // rival's write or attempt 2's, and the id-10/11 inserts
            // exist exactly once.
            const finalRows = await harness.adminExecute("select id, label from voltis_live_trx_composed order by id");
            expect(finalRows.rows).toEqual([
                { id: 1, label: "rival-took-it" },
                { id: 2, label: "updated-attempt-2" },
                { id: 10, label: "direct-attempt-2" },
                { id: 11, label: "batched-attempt-2" },
            ]);
        }, 10_000);
    });

    describe("connection loss and hooks", () => {
        liveTest("a backend killed mid-transaction surfaces as connection loss, persists nothing, and the pool heals with a fresh backend", async () => {
            await harness.adminExecuteRaw("create table voltis_live_trx_killed (id int)");

            await withLiveConnection("voltis-live-trx-killed", async (connection) =>
            {
                let observedFailure: unknown = null;
                let victimPid = -1;

                try
                {
                    await connection.transaction(async (transaction) =>
                    {
                        await transaction.insert("insert into voltis_live_trx_killed (id) values (1)");
                        victimPid = await transaction.scalar<number>("select pg_backend_pid()");

                        await harness.terminateBackend(victimPid);
                        await transaction.select("select 1 as probe");
                    });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(ConnectionLostError);

                const healedPid = await connection.scalar<number>("select pg_backend_pid()");
                expect(healedPid).not.toBe(victimPid);
                expect(connection.stats().write.evictedTotal).toBeGreaterThanOrEqual(1);
            });

            const rowCount = await harness.adminExecute("select count(*) as row_count from voltis_live_trx_killed");
            expect(Number(rowCount.rows[0]?.["row_count"])).toBe(0);
        }, 10_000);

        liveTest("afterCommit hooks run over a real commit — the hook reads its transaction's row from ANOTHER session, proving durability at hook time", async () => {
            await harness.adminExecuteRaw("create table voltis_live_trx_hooks (label text)");

            await withLiveConnection("voltis-live-trx-hooks", async (connection) =>
            {
                let rowsSeenByHook = -1;

                await connection.transaction(async (transaction) =>
                {
                    transaction.afterCommit(async () =>
                    {
                        const adminView = await harness.adminExecute(
                            "select count(*) as row_count from voltis_live_trx_hooks where label = $1",
                            ["durable-at-hook-time"]
                        );
                        rowsSeenByHook = Number(adminView.rows[0]?.["row_count"]);
                    });

                    await transaction.insert("insert into voltis_live_trx_hooks (label) values ($1)", ["durable-at-hook-time"]);
                });

                expect(rowsSeenByHook).toBe(1);
            });
        });
    });

    describe("savepoint scopes run one at a time, and rollback listeners follow the server", () => {
        /** An object whose id comes from INSERT … RETURNING — the shape a rollback listener exists to keep honest. */
        type TrackedRow = { readonly code: string; id: number | null };

        /** Insert `row`, adopt its id, and register the listener that clears it if the insert is undone. */
        async function insertTracked(
            transaction: DatabaseTransaction,
            tableName: string,
            row: TrackedRow,
            events: string[] = []
        ): Promise<void>
        {
            const [insertedRow] = await transaction.insertReturning(`insert into ${tableName} (code) values ($1) returning id`, [row.code]);

            row.id = Number(insertedRow?.["id"]);

            const session = TransactionScope.activeSessionFor("primary");

            if (session === null)
            {
                throw new Error("expected an active transaction on 'primary'");
            }

            session.registerRollbackListener(() =>
            {
                events.push(`undo ${row.code}`);
                row.id = null;
            });
        }

        /** The ids the server holds for these codes, read by the admin connection — `null` for a code it does not hold. */
        async function storedIds(tableName: string, codes: readonly string[]): Promise<Record<string, number | null>>
        {
            const result = await harness.adminExecute(`select code, id from ${tableName} where code = any($1)`, [codes]);
            const idsByCode: Record<string, number | null> = Object.fromEntries(codes.map((code) => [code, null]));

            for (const row of result.rows)
            {
                idsByCode[String(row["code"])] = Number(row["id"]);
            }

            return idsByCode;
        }

        async function failureOf(work: Promise<unknown>): Promise<unknown>
        {
            try
            {
                await work;

                return null;
            }
            catch (thrown)
            {
                return thrown;
            }
        }

        liveTest("two nested transaction() calls under Promise.all are refused before the second opens — the transaction is not lost to 3B001", async () => {
            // Regression: both savepoints opened, the first scope's
            // RELEASE destroyed the second's savepoint at the server,
            // and the second's own RELEASE failed with 3B001 — the
            // whole transaction lost although neither scope failed.
            await harness.adminExecuteRaw("create table voltis_live_scope_siblings (id serial primary key, code text not null)");

            await withLiveConnection("voltis-live-scope-siblings", async (connection) =>
            {
                const failure = await failureOf(connection.transaction(async () =>
                {
                    await Promise.all([
                        connection.transaction(async (transaction) =>
                        {
                            await transaction.insert("insert into voltis_live_scope_siblings (code) values ($1)", ["left"]);
                        }),
                        connection.transaction(async (transaction) =>
                        {
                            await transaction.insert("insert into voltis_live_scope_siblings (code) values ($1)", ["right"]);
                        }),
                    ]);
                }));

                expect(failure).toBeInstanceOf(SavepointScopeConflictError);
                expect((failure as SavepointScopeConflictError).conflict).toBe(SavepointScopeConflict.OutsideOpenScope);

                // Awaited one at a time, the same pair commits.
                await connection.transaction(async () =>
                {
                    for (const code of ["left", "right"])
                    {
                        await connection.transaction(async (transaction) =>
                        {
                            await transaction.insert("insert into voltis_live_scope_siblings (code) values ($1)", [code]);
                        });
                    }
                });
            });

            const storedCodes = await harness.adminExecute("select code from voltis_live_scope_siblings order by id");
            expect(storedCodes.rows).toEqual([{ code: "left" }, { code: "right" }]);
        }, 10_000);

        liveTest("a sibling's insert beside an open scope is refused instead of being undone with the scope behind its caller's back", async () => {
            // Regression: the sibling's insert ran inside the open
            // savepoint, so the scope's rollback took it too while the
            // sibling's caller had already been told it succeeded.
            await harness.adminExecuteRaw("create table voltis_live_scope_beside (id serial primary key, code text not null)");

            let siblingFailure: unknown = null;

            await withLiveConnection("voltis-live-scope-beside", async (connection) =>
            {
                await connection.transaction(async (transaction) =>
                {
                    let openScope: () => void = () => undefined;
                    const scopeIsOpen = new Promise<void>((resolve) =>
                    {
                        openScope = resolve;
                    });

                    await Promise.all([
                        failureOf(transaction.savepoint(async () =>
                        {
                            await transaction.insert("insert into voltis_live_scope_beside (code) values ($1)", ["scope"]);
                            openScope();
                            await Bun.sleep(50);
                            throw new Error("the scope fails");
                        })),
                        (async () =>
                        {
                            await scopeIsOpen;
                            siblingFailure = await failureOf(transaction.insert("insert into voltis_live_scope_beside (code) values ($1)", ["sibling"]));
                        })(),
                    ]);
                });
            });

            expect(siblingFailure).toBeInstanceOf(SavepointScopeConflictError);

            const storedCodes = await harness.adminExecute("select code from voltis_live_scope_beside");
            expect(storedCodes.rows).toEqual([]);
        }, 10_000);

        liveTest("rollback listeners undo exactly what the server undid — a real 23505 in a scope clears the scope's id, the outer row and id stand", async () => {
            await harness.adminExecuteRaw("create table voltis_live_scope_undo (id serial primary key, code text not null unique)");

            const outerRow: TrackedRow = { code: "outer", id: null };
            const scopeRow: TrackedRow = { code: "scope", id: null };

            await withLiveConnection("voltis-live-scope-undo", async (connection) =>
            {
                await connection.transaction(async (transaction) =>
                {
                    await insertTracked(transaction, "voltis_live_scope_undo", outerRow);

                    const scopeFailure = await failureOf(transaction.savepoint(async () =>
                    {
                        await insertTracked(transaction, "voltis_live_scope_undo", scopeRow);
                        await transaction.insert("insert into voltis_live_scope_undo (code) values ($1)", ["outer"]);
                    }));

                    expect(scopeFailure).toBeInstanceOf(UniqueViolationError);
                });
            });

            expect(scopeRow.id).toBeNull();
            expect(await storedIds("voltis_live_scope_undo", ["outer", "scope"])).toEqual({ outer: outerRow.id, scope: null });
        }, 10_000);

        liveTest("a session the server ended before COMMIT settles rolled back — COMMIT is never sent, listeners and afterRollback hooks run, nothing is reported ambiguous", async () => {
            // Regression: COMMIT went to the dead socket and its failure
            // was reported as the unknown outcome, so the listeners were
            // dropped and the id outlived a row that never committed.
            await harness.adminExecuteRaw("create table voltis_live_scope_idle (id serial primary key, code text not null)");

            const capturedLogs = installCapturingLogger();
            const row: TrackedRow = { code: "idle", id: null };
            const events: string[] = [];
            let failure: unknown = null;

            try
            {
                await withLiveConnection("voltis-live-scope-idle", async (connection) =>
                {
                    failure = await failureOf(connection.transaction(async (transaction) =>
                    {
                        await insertTracked(transaction, "voltis_live_scope_idle", row, events);
                        transaction.afterRollback(() =>
                        {
                            events.push("afterRollback");
                        });

                        // Idle past the allowance: the server ends the
                        // session, and the transaction with it.
                        await Bun.sleep(900);
                    }, { idleInTransactionTimeoutMs: 300 }));
                });
                await log().flush();

                expect(failure).toBeInstanceOf(ConnectionLostError);
                expect(events).toEqual(["undo idle", "afterRollback"]);
                expect(row.id).toBeNull();
                expect(capturedLogs.transport.records().some((record) => record.message.includes("outcome is UNKNOWN"))).toBe(false);
            }
            finally
            {
                capturedLogs.restore();
            }

            expect(await storedIds("voltis_live_scope_idle", ["idle"])).toEqual({ idle: null });
        }, 10_000);

        liveTest("a COMMIT whose answer is lost mid-flight stays unknown — the listeners are dropped and the id stays, the fail-loud direction", async () => {
            // A deferred constraint trigger that ends its own backend
            // makes the COMMIT itself lose its connection. Whatever the
            // server did, the client cannot know, so undoing the id
            // could make a later commit write the row twice.
            await harness.adminExecuteRaw(
                "create table voltis_live_scope_lost (id serial primary key, code text not null); " +
                "create function voltis_live_scope_end_own_backend() returns trigger language plpgsql as " +
                "$$ begin perform pg_terminate_backend(pg_backend_pid()); return null; end $$; " +
                "create constraint trigger voltis_live_scope_end_at_commit after insert on voltis_live_scope_lost " +
                "deferrable initially deferred for each row execute function voltis_live_scope_end_own_backend();"
            );

            const row: TrackedRow = { code: "lost", id: null };
            const events: string[] = [];
            let failure: unknown = null;

            await withLiveConnection("voltis-live-scope-lost", async (connection) =>
            {
                failure = await failureOf(connection.transaction(async (transaction) =>
                {
                    await insertTracked(transaction, "voltis_live_scope_lost", row, events);
                    transaction.afterCommit(() =>
                    {
                        events.push("afterCommit");
                    });
                    transaction.afterRollback(() =>
                    {
                        events.push("afterRollback");
                    });
                }));
            });

            expect(failure).toBeInstanceOf(ConnectionLostError);
            expect(events).toEqual([]);
            expect(row.id).not.toBeNull();
        }, 10_000);

        liveTest("listeners undo a serialisation-failure attempt before the retry — only the surviving attempt's row and id stand", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_scope_ssi (id int primary key, on_duty boolean); " +
                "insert into voltis_live_scope_ssi values (1, true), (2, true); " +
                "create table voltis_live_scope_ssi_audit (id serial primary key, code text not null);"
            );
            const rival = await openRivalSession("voltis-live-scope-ssi-rival");
            const attemptRows: TrackedRow[] = [];
            const events: string[] = [];

            try
            {
                await rivalExecute(rival, "begin isolation level serializable");
                await rivalExecute(rival, "select on_duty from voltis_live_scope_ssi where id = 2");
                await rivalExecute(rival, "update voltis_live_scope_ssi set on_duty = false where id = 1");

                await withLiveConnection("voltis-live-scope-ssi", async (connection) =>
                {
                    await connection.transaction(async (transaction) =>
                    {
                        const row: TrackedRow = { code: `attempt ${attemptRows.length + 1}`, id: null };

                        attemptRows.push(row);
                        events.push(`${row.code} starts`);
                        await insertTracked(transaction, "voltis_live_scope_ssi_audit", row, events);
                        await transaction.select("select on_duty from voltis_live_scope_ssi where id = 1");
                        await transaction.update("update voltis_live_scope_ssi set on_duty = false where id = 2");

                        if (attemptRows.length === 1)
                        {
                            await rivalExecute(rival, "commit");
                        }
                    }, { isolation: "serializable", retries: 1 });
                });
            }
            finally
            {
                await rival.close();
            }

            expect(events).toEqual(["attempt 1 starts", "undo attempt 1", "attempt 2 starts"]);
            expect(attemptRows.map((row) => row.id === null)).toEqual([true, false]);
            expect(await storedIds("voltis_live_scope_ssi_audit", ["attempt 1", "attempt 2"])).toEqual({
                "attempt 1": null,
                "attempt 2": attemptRows[1]?.id ?? null,
            });
        }, 10_000);
    });
});
