import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { SavepointScopeConflict } from "@voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "@voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import {
    CapturingTransport,
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { ManualDatabaseTransaction } from "@voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";

/**
 * Rollback listeners undo in-memory state built on a transaction's
 * work, and must run exactly when that work is undone: on every exit
 * that ends rolled back — a savepoint scope's rollback, the
 * transaction's own, a rollback before a retry — and never when the
 * work may stand. These cases walk every settlement exit with a
 * listener journal that records what ran, in what order, and when.
 */

ensureTestLoggerBootstrapped();

type ListenerHarness = {
    readonly connection: DatabaseConnection;
    readonly openedConnections: readonly FakeDriverConnection[];
    texts(connectionIndex?: number): readonly string[];
};

function buildHarness(options: {
    readonly configure?: (fakeConnection: FakeDriverConnection, connectionIndex: number) => void;
    readonly executeLatencyMs?: number;
} = {}): ListenerHarness
{
    const configure = options.configure;
    const database = FakeDatabase.create({
        ...(options.executeLatencyMs === undefined ? {} : { connectionOptions: { executeLatencyMs: options.executeLatencyMs } }),
        fallbackApplicationName: "fallback-app",
        defaultResult: { rows: [{ answer: 1 }], affectedCount: 1 },
    });

    if (configure !== undefined)
    {
        database.prepareEachConnection((fakeConnection, opened) => configure(fakeConnection, opened.connectionNumber - 1));
    }

    return {
        connection: database.manager.connection(),
        openedConnections: database.connections,
        texts: (connectionIndex: number = 0): readonly string[] =>
            (database.connections[connectionIndex]?.executedStatements ?? []).map((statement) => statement.text),
    };
}

function activeSession(): TransactionSession
{
    const session = TransactionScope.activeSessionFor("primary");

    if (session === null)
    {
        throw new Error("expected an active transaction on 'primary'");
    }

    return session;
}

/**
 * A manual handle is never ambient, so its session is read off the
 * handle: the listener journal is internal and the exported handle
 * deliberately has no way to reach it.
 */
function sessionOf(manualTransaction: ManualDatabaseTransaction): TransactionSession
{
    return (manualTransaction as unknown as { readonly session: TransactionSession }).session;
}

/** Register a listener that records `label` in `events` when it runs. */
function recordUndo(events: string[], label: string, session: TransactionSession = activeSession()): void
{
    session.registerRollbackListener(() =>
    {
        events.push(`undo ${label}`);
    });
}

/** Fail the statement whose text is exactly `text`, for its first `times` executions. */
function failExactly(fakeConnection: FakeDriverConnection, text: string, failure: () => Error, times: number = Number.POSITIVE_INFINITY): void
{
    let remainingFailures = times;

    fakeConnection.scriptComputedResultFor(text, (statement) =>
    {
        if (statement.text === text && remainingFailures > 0)
        {
            remainingFailures -= 1;
            throw failure();
        }

        return { rows: [{ answer: 1 }], affectedCount: 1 };
    });
}

function uniqueViolation(sql: string): QueryExecutionError
{
    return new QueryExecutionError("duplicate key value violates unique constraint", { sqlState: "23505", sql, parameterCount: 0 });
}

function deadlock(sql: string): DeadlockDetectedError
{
    return new DeadlockDetectedError("deadlock detected", { sqlState: "40P01", sql, parameterCount: 0 });
}

function connectionLoss(): ConnectionLostError
{
    return new ConnectionLostError("postgres://fake:***@fake-host:5432/fake_database", "scripted loss");
}

/** The error a promise rejected with, or `null` when it resolved. */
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

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();
    restoreLogger = installed.restore;

    return installed.transport;
}

/**
 * Register a listener that throws between two that record their undo
 * in `events`, so a case can tell the failure was reported and the
 * listeners either side of it still ran.
 */
function recordUndoAroundAThrowingListener(events: string[], session: TransactionSession = activeSession()): void
{
    recordUndo(events, "first", session);
    session.registerRollbackListener(() =>
    {
        throw new Error("the listener broke");
    });
    recordUndo(events, "last", session);
}

/**
 * The throwing listener was reported once, at error, for the
 * transaction's rollback; the listeners either side of it ran, newest
 * first; and the connection was released, so the throw cut no exit
 * short.
 */
async function expectThrowingListenerReported(
    harness: ListenerHarness,
    capturedLogs: CapturingTransport,
    events: readonly string[]
): Promise<void>
{
    await log().flush();

    const listenerFailures = capturedLogs.records().filter(
        (record) => record.message.includes("A rollback listener on 'primary' failed")
    );

    expect(events).toEqual(["undo last", "undo first"]);
    expect(listenerFailures.map((record) => [record.levelName, record.context["rolledBackScope"], record.context["error"]])).toEqual([
        ["ERROR", "the transaction", "the listener broke"],
    ]);
    expect(harness.connection.stats().write.inUse).toBe(0);
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("rollback listeners", () => {
    describe("a savepoint scope's rollback", () => {
        test("runs the scope's own listeners, newest first; the outer ones are dropped unrun when the transaction commits", async () => {
            const harness = buildHarness();
            const events: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "outer, first");
                await failureOf(transaction.savepoint(async () =>
                {
                    recordUndo(events, "scope, first");
                    recordUndo(events, "scope, last");
                    throw new Error("the scope fails");
                }));
                events.push("scope caught");
                recordUndo(events, "outer, last");
            });

            expect(events).toEqual(["undo scope, last", "undo scope, first", "scope caught"]);
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("runs the listeners of the scopes released into it; the transaction's own rollback runs the rest", async () => {
            const harness = buildHarness();
            const events: string[] = [];

            await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "outer");
                await failureOf(transaction.savepoint(async () =>
                {
                    recordUndo(events, "middle, first");
                    await transaction.savepoint(async () =>
                    {
                        recordUndo(events, "released inner");
                    });
                    recordUndo(events, "middle, last");
                    throw new Error("the middle scope fails");
                }));
                events.push("middle caught");
                throw new Error("the transaction fails");
            }));

            expect(events).toEqual(["undo middle, last", "undo released inner", "undo middle, first", "middle caught", "undo outer"]);
        });

        test("runs for a nested transaction() exactly as for trx.savepoint", async () => {
            const harness = buildHarness();
            const events: string[] = [];

            await harness.connection.transaction(async () =>
            {
                recordUndo(events, "outer");
                await failureOf(harness.connection.transaction(async () =>
                {
                    recordUndo(events, "nested");
                    throw new Error("the nested transaction fails");
                }));
            });

            expect(events).toEqual(["undo nested"]);
        });

        test("runs when the scope's work swallowed its own statement failure — the scope still rolls back", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => fakeConnection.scriptFailureFor("doomed insert", uniqueViolation("doomed insert")),
            });
            const events: string[] = [];
            let scopeFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                scopeFailure = await failureOf(transaction.savepoint(async () =>
                {
                    recordUndo(events, "scope");
                    await failureOf(transaction.insert("doomed insert"));
                }));
            });

            expect(scopeFailure).toBeInstanceOf(TransactionAbortedError);
            expect(events).toEqual(["undo scope"]);
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("waits for the transaction's rollback when ROLLBACK TO SAVEPOINT itself fails, and every listener then runs once", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => fakeConnection.scriptFailureFor("rollback to savepoint", uniqueViolation("rollback to savepoint")),
            });
            const events: string[] = [];

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "outer");
                await failureOf(transaction.savepoint(async () =>
                {
                    recordUndo(events, "scope");
                    throw new Error("the scope fails");
                }));
                events.push("scope caught");
            }));

            expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);
            expect(events).toEqual(["scope caught", "undo scope", "undo outer"]);
        });

        test("runs the scope's listeners the moment ROLLBACK TO SAVEPOINT succeeds, even when the RELEASE after it fails", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => fakeConnection.scriptFailureFor('release savepoint "voltis_savepoint_1"', uniqueViolation("release")),
            });
            const events: string[] = [];

            await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "outer");
                await failureOf(transaction.savepoint(async () =>
                {
                    recordUndo(events, "scope");
                    throw new Error("the scope fails");
                }));
                events.push("scope caught");
            }));

            expect(events).toEqual(["undo scope", "scope caught", "undo outer"]);
        });
    });

    describe("the transaction's own rollback", () => {
        test("runs every listener newest first, BEFORE the connection is released and before the afterRollback hooks", async () => {
            const harness = buildHarness();
            const events: string[] = [];

            await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "first");
                activeSession().registerRollbackListener(() =>
                {
                    events.push(`connections in use while undoing: ${harness.connection.stats().write.inUse}`);
                });
                recordUndo(events, "last");
                transaction.afterRollback(() =>
                {
                    events.push(`connections in use in the hook: ${harness.connection.stats().write.inUse}`);
                });
                throw new Error("the callback fails");
            }));

            expect(events).toEqual([
                "undo last",
                "connections in use while undoing: 1",
                "undo first",
                "connections in use in the hook: 0",
            ]);
        });

        test("runs when the callback swallowed a statement failure and returned — COMMIT is never sent", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => fakeConnection.scriptFailureFor("doomed insert", uniqueViolation("doomed insert")),
            });
            const events: string[] = [];

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "before the failure");
                await failureOf(transaction.insert("doomed insert"));
                recordUndo(events, "after the failure");
            }));

            expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);
            expect(events).toEqual(["undo after the failure", "undo before the failure"]);
            expect(harness.texts()).not.toContain("commit");
        });

        test("runs when an abort is found inside the queued COMMIT link and ROLLBACK goes in its place", async () => {
            const harness = buildHarness({
                executeLatencyMs: 15,
                configure: (fakeConnection) => fakeConnection.scriptFailureFor("late doomed insert", uniqueViolation("late doomed insert")),
            });
            const events: string[] = [];
            let lateInsert: Promise<unknown> = Promise.resolve();

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "queued");
                lateInsert = failureOf(transaction.insert("late doomed insert"));
            }));

            expect(await lateInsert).toBeInstanceOf(QueryExecutionError);
            expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);
            expect(events).toEqual(["undo queued"]);
            expect(harness.texts()).toEqual(["begin", "late doomed insert", "rollback"]);
        });

        test("runs when COMMIT itself fails with a server error — the server rolled back — and the afterRollback hooks follow", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => failExactly(fakeConnection, "commit", () => uniqueViolation("commit")),
            });
            const events: string[] = [];

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "work");
                transaction.afterCommit(() =>
                {
                    events.push("afterCommit");
                });
                transaction.afterRollback(() =>
                {
                    events.push("afterRollback");
                });
            }));

            expect(transactionFailure).toBeInstanceOf(QueryExecutionError);
            expect(events).toEqual(["undo work", "afterRollback"]);
        });

        test("runs when the ROLLBACK statement fails on the wire — the transaction ends rolled back regardless — and the callback's error propagates", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => failExactly(fakeConnection, "rollback", connectionLoss),
            });
            const events: string[] = [];
            const callbackError = new Error("the callback's own failure");

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "work");
                transaction.afterRollback(() =>
                {
                    events.push("afterRollback");
                });
                throw callbackError;
            }));

            expect(transactionFailure).toBe(callbackError);
            expect(events).toEqual(["undo work", "afterRollback"]);
        });

        test("runs when the session is lost mid-transaction — no ROLLBACK is sent to it — scope listeners included", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => fakeConnection.scriptFailureFor("lost insert", connectionLoss()),
            });
            const events: string[] = [];

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "outer");
                await transaction.savepoint(async () =>
                {
                    recordUndo(events, "scope");
                    await transaction.savepoint(async () =>
                    {
                        recordUndo(events, "inner scope");
                        await transaction.insert("lost insert");
                    });
                });
            }));

            expect(transactionFailure).toBeInstanceOf(ConnectionLostError);
            expect(events).toEqual(["undo inner scope", "undo scope", "undo outer"]);
            expect(harness.texts()).not.toContain("rollback");
        });
    });

    describe("a rollback before a retry", () => {
        test("runs the failed attempt's listeners before the next attempt starts — the hooks are discarded, the listeners are not", async () => {
            // A retry must start from in-memory state that matches the
            // database; only the hooks are the retried attempt's to
            // forget.
            const harness = buildHarness({
                configure: (fakeConnection, connectionIndex) =>
                {
                    if (connectionIndex === 0)
                    {
                        failExactly(fakeConnection, "contended update", () => deadlock("contended update"), 1);
                    }
                },
            });
            const events: string[] = [];
            let attemptNumber = 0;

            await harness.connection.transaction(async (transaction) =>
            {
                attemptNumber += 1;
                events.push(`attempt ${attemptNumber} starts`);
                recordUndo(events, `attempt ${attemptNumber}, outer`);
                transaction.afterCommit(() =>
                {
                    events.push(`attempt ${attemptNumber} afterCommit`);
                });
                transaction.afterRollback(() =>
                {
                    events.push(`attempt ${attemptNumber} afterRollback`);
                });
                await transaction.savepoint(async () =>
                {
                    recordUndo(events, `attempt ${attemptNumber}, scope`);
                    await transaction.update("contended update");
                });
            }, { retries: 1 });

            expect(events).toEqual([
                "attempt 1 starts",
                "undo attempt 1, scope",
                "undo attempt 1, outer",
                "attempt 2 starts",
                "attempt 2 afterCommit",
            ]);
            expect(harness.texts(0)).not.toContain('rollback to savepoint "voltis_savepoint_1"');
        });

        test("runs for every attempt when the retries run out; only the final attempt's afterRollback hooks run", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => failExactly(fakeConnection, "contended update", () => deadlock("contended update")),
            });
            const events: string[] = [];
            let attemptNumber = 0;

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                attemptNumber += 1;
                events.push(`attempt ${attemptNumber} starts`);
                recordUndo(events, `attempt ${attemptNumber}`);
                transaction.afterRollback(() =>
                {
                    events.push(`attempt ${attemptNumber} afterRollback`);
                });
                await transaction.update("contended update");
            }, { retries: 1 }));

            expect(transactionFailure).toBeInstanceOf(DeadlockDetectedError);
            expect(events).toEqual(["attempt 1 starts", "undo attempt 1", "attempt 2 starts", "undo attempt 2", "attempt 2 afterRollback"]);
        });

        test("runs when the class-40 failure arrives at COMMIT itself", async () => {
            const harness = buildHarness({
                configure: (fakeConnection, connectionIndex) =>
                {
                    if (connectionIndex === 0)
                    {
                        failExactly(
                            fakeConnection,
                            "commit",
                            () => new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "commit", parameterCount: 0 }),
                            1
                        );
                    }
                },
            });
            const events: string[] = [];
            let attemptNumber = 0;

            await harness.connection.transaction(async (transaction) =>
            {
                attemptNumber += 1;
                events.push(`attempt ${attemptNumber} starts`);
                recordUndo(events, `attempt ${attemptNumber}`);
                transaction.afterCommit(() =>
                {
                    events.push(`attempt ${attemptNumber} afterCommit`);
                });
            }, { retries: 1 });

            expect(events).toEqual(["attempt 1 starts", "undo attempt 1", "attempt 2 starts", "attempt 2 afterCommit"]);
        });
    });

    describe("COMMIT and the work that may stand", () => {
        test("a successful COMMIT drops every listener unrun, released scopes' included", async () => {
            const harness = buildHarness();
            const events: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "outer");
                await transaction.savepoint(async () =>
                {
                    recordUndo(events, "scope");
                    await transaction.savepoint(async () =>
                    {
                        recordUndo(events, "inner scope");
                    });
                });
            });

            expect(events).toEqual([]);
        });

        test("a COMMIT sent and then lost with the connection drops the listeners unrun — the work may have committed", async () => {
            // Undoing in-memory state for work that may stand would
            // invite a duplicate write; the outcome is reported as
            // unknown instead, and neither hook queue runs.
            const capturedLogs = captureLogs();
            const harness = buildHarness({
                configure: (fakeConnection) => failExactly(fakeConnection, "commit", connectionLoss),
            });
            const events: string[] = [];
            let sessionUsed: TransactionSession | null = null;

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                sessionUsed = activeSession();
                recordUndo(events, "work");
                transaction.afterCommit(() =>
                {
                    events.push("afterCommit");
                });
                transaction.afterRollback(() =>
                {
                    events.push("afterRollback");
                });
            }));
            await log().flush();

            expect(transactionFailure).toBeInstanceOf(ConnectionLostError);
            expect(events).toEqual([]);
            expect((sessionUsed as TransactionSession | null)?.dropRollbackListeners()).toBe(0);
            expect(capturedLogs.records().some((record) => record.message.includes("outcome is UNKNOWN"))).toBe(true);
        });

        test("a connection already gone before COMMIT runs the listeners — COMMIT was never sent, so the transaction rolled back", async () => {
            // Regression: the COMMIT was once sent to the dead socket
            // and its failure reported as an unknown outcome, so the
            // listeners were dropped although nothing had committed.
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const events: string[] = [];

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                await transaction.insert("work before the connection dies");
                recordUndo(events, "work");
                transaction.afterRollback(() =>
                {
                    events.push("afterRollback");
                });
                harness.openedConnections[0]?.simulateDeath();
            }));
            await log().flush();

            expect(transactionFailure).toBeInstanceOf(ConnectionLostError);
            expect(events).toEqual(["undo work", "afterRollback"]);
            expect(harness.texts()).not.toContain("commit");
            expect(capturedLogs.records().some((record) => record.message.includes("outcome is UNKNOWN"))).toBe(false);
        });
    });

    describe("manual handles and the leak net", () => {
        test("commit() drops, rollback() runs, and a commit() refused on an aborted handle leaves them for its rollback(), which runs them once", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => fakeConnection.scriptFailureFor("doomed insert", uniqueViolation("doomed insert")),
            });
            const events: string[] = [];

            const committedTransaction = await harness.connection.beginTransaction();
            recordUndo(events, "committed", sessionOf(committedTransaction));
            await committedTransaction.commit();

            const rolledBackTransaction = await harness.connection.beginTransaction();
            recordUndo(events, "rolled back", sessionOf(rolledBackTransaction));
            await rolledBackTransaction.rollback();

            const abortedTransaction = await harness.connection.beginTransaction();
            recordUndo(events, "aborted", sessionOf(abortedTransaction));
            await failureOf(abortedTransaction.insert("doomed insert"));

            expect(await failureOf(abortedTransaction.commit())).toBeInstanceOf(TransactionAbortedError);
            events.push("commit refused");

            await abortedTransaction.rollback();

            expect(await failureOf(abortedTransaction.rollback())).toBeInstanceOf(TransactionSettledError);
            expect(events).toEqual(["undo rolled back", "commit refused", "undo aborted"]);
        });

        test("the request-settlement leak net rolls a leaked handle back, and its listeners run", async () => {
            // The leak warning is the leak-net suite's subject, not this one's.
            captureLogs();

            const harness = buildHarness();
            const events: string[] = [];
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                const leakedTransaction = await harness.connection.beginTransaction();

                recordUndo(events, "leaked", sessionOf(leakedTransaction));
                await leakedTransaction.insert("work the leak abandons");
            }, { store });

            store.dispose({ outcome: "completed" });
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(events).toEqual(["undo leaked"]);
            expect(harness.texts().at(-1)).toBe("rollback");
        });
    });

    describe("failures and registration", () => {
        test("a throwing listener is logged at error and the rest still run — the error that caused the rollback is untouched", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const events: string[] = [];
            const callbackError = new Error("the callback's own failure");

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                recordUndo(events, "first");
                activeSession().registerRollbackListener(() =>
                {
                    throw new Error("the listener broke");
                });
                recordUndo(events, "last");
                await failureOf(transaction.savepoint(async () =>
                {
                    recordUndo(events, "scope, first");
                    activeSession().registerRollbackListener(() =>
                    {
                        throw new Error("the scope listener broke");
                    });
                    recordUndo(events, "scope, last");
                    throw new Error("the scope fails");
                }));
                throw callbackError;
            }));
            await log().flush();

            const listenerFailures = capturedLogs.records().filter(
                (record) => record.message.includes("A rollback listener on 'primary' failed")
            );

            expect(transactionFailure).toBe(callbackError);
            expect(events).toEqual(["undo scope, last", "undo scope, first", "undo last", "undo first"]);
            expect(listenerFailures.map((record) => [record.levelName, record.context["rolledBackScope"], record.context["error"]])).toEqual([
                ["ERROR", "savepoint 'voltis_savepoint_1'", "the scope listener broke"],
                ["ERROR", "the transaction", "the listener broke"],
            ]);
        });

        // A scope's rollback and the transaction's rollback after a
        // throw are the case above; these are the settlement's other
        // exits that end rolled back, one case for each path through the
        // settler. A throw escaping any of them would skip the
        // connection's release and bury the error that ended the
        // transaction.
        describe("on the settlement's other exits that end rolled back, a throwing listener is reported the same way", () => {
            test("when the callback swallowed a statement failure and returned", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness({
                    configure: (fakeConnection) => fakeConnection.scriptFailureFor("doomed insert", uniqueViolation("doomed insert")),
                });
                const events: string[] = [];

                const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
                {
                    recordUndoAroundAThrowingListener(events);
                    await failureOf(transaction.insert("doomed insert"));
                }));

                expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("when an abort is found inside the queued COMMIT link and ROLLBACK goes in its place", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness({
                    executeLatencyMs: 15,
                    configure: (fakeConnection) => fakeConnection.scriptFailureFor("late doomed insert", uniqueViolation("late doomed insert")),
                });
                const events: string[] = [];
                let lateInsert: Promise<unknown> = Promise.resolve();

                const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
                {
                    recordUndoAroundAThrowingListener(events);
                    lateInsert = failureOf(transaction.insert("late doomed insert"));
                }));

                expect(await lateInsert).toBeInstanceOf(QueryExecutionError);
                expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);
                expect(harness.texts()).toEqual(["begin", "late doomed insert", "rollback"]);
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("when COMMIT itself fails with a server error", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness({
                    configure: (fakeConnection) => failExactly(fakeConnection, "commit", () => uniqueViolation("commit")),
                });
                const events: string[] = [];

                const transactionFailure = await failureOf(harness.connection.transaction(async () =>
                {
                    recordUndoAroundAThrowingListener(events);
                }));

                expect(transactionFailure).toBeInstanceOf(QueryExecutionError);
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("when COMMIT is never sent, because the connection is already gone", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness();
                const events: string[] = [];

                const transactionFailure = await failureOf(harness.connection.transaction(async () =>
                {
                    recordUndoAroundAThrowingListener(events);
                    harness.openedConnections[0]?.simulateDeath();
                }));

                expect(transactionFailure).toBeInstanceOf(ConnectionLostError);
                expect(harness.texts()).not.toContain("commit");
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("when the ROLLBACK statement fails on the wire", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness({
                    configure: (fakeConnection) => failExactly(fakeConnection, "rollback", connectionLoss),
                });
                const events: string[] = [];
                const callbackError = new Error("the callback's own failure");

                const transactionFailure = await failureOf(harness.connection.transaction(async () =>
                {
                    recordUndoAroundAThrowingListener(events);
                    throw callbackError;
                }));

                expect(transactionFailure).toBe(callbackError);
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("when the session is lost mid-transaction and no ROLLBACK is sent", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness({
                    configure: (fakeConnection) => fakeConnection.scriptFailureFor("lost insert", connectionLoss()),
                });
                const events: string[] = [];

                const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
                {
                    recordUndoAroundAThrowingListener(events);
                    await transaction.insert("lost insert");
                }));

                expect(transactionFailure).toBeInstanceOf(ConnectionLostError);
                expect(harness.texts()).not.toContain("rollback");
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("when the callback returns with a savepoint scope still open", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness();
                const events: string[] = [];
                let openScope: Promise<unknown> = Promise.resolve();

                const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
                {
                    recordUndoAroundAThrowingListener(events);
                    openScope = failureOf(transaction.savepoint(async () =>
                    {
                        await new Promise((resolve) => setTimeout(resolve, 10));
                    }));
                    await new Promise((resolve) => setTimeout(resolve, 1));
                }));

                expect(transactionFailure).toBeInstanceOf(SavepointScopeConflictError);
                expect((transactionFailure as SavepointScopeConflictError).conflict).toBe(SavepointScopeConflict.ScopeOpenAtCommit);
                expect(await openScope).toBeInstanceOf(TransactionSettledError);
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("before a retry — and the retried attempt still commits", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness({
                    configure: (fakeConnection, connectionIndex) =>
                    {
                        if (connectionIndex === 0)
                        {
                            failExactly(fakeConnection, "contended update", () => deadlock("contended update"), 1);
                        }
                    },
                });
                const events: string[] = [];
                let attemptNumber = 0;

                await harness.connection.transaction(async (transaction) =>
                {
                    attemptNumber += 1;

                    if (attemptNumber === 1)
                    {
                        recordUndoAroundAThrowingListener(events);
                    }

                    await transaction.update("contended update");
                }, { retries: 1 });

                expect(attemptNumber).toBe(2);
                expect(harness.texts().filter((text) => text === "begin" || text === "rollback" || text === "commit")).toEqual(["begin", "rollback", "begin", "commit"]);
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("on a manual rollback()", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness();
                const events: string[] = [];
                const manualTransaction = await harness.connection.beginTransaction();

                recordUndoAroundAThrowingListener(events, sessionOf(manualTransaction));
                await manualTransaction.rollback();

                expect(manualTransaction.isSettled).toBe(true);
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });

            test("when the request-settlement leak net rolls a leaked handle back", async () => {
                const capturedLogs = captureLogs();
                const harness = buildHarness();
                const events: string[] = [];
                const store = new RequestScopedInstanceStore();

                await runInTestRequestScope(async () =>
                {
                    const leakedTransaction = await harness.connection.beginTransaction();

                    recordUndoAroundAThrowingListener(events, sessionOf(leakedTransaction));
                    await leakedTransaction.insert("work the leak abandons");
                }, { store });

                store.dispose({ outcome: "completed" });
                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(harness.texts().at(-1)).toBe("rollback");
                await expectThrowingListenerReported(harness, capturedLogs, events);
            });
        });

        test("a listener cannot be registered once settlement has begun — nothing would ever run it", async () => {
            const harness = buildHarness();
            let sessionUsed: TransactionSession | null = null;

            await harness.connection.transaction(async () =>
            {
                sessionUsed = activeSession();
            });

            expect(() => (sessionUsed as TransactionSession | null)?.registerRollbackListener(() => undefined))
                .toThrow(TransactionSettledError);
        });

        test("a listener registered after its scope rolled back is refused — that rollback has already run, so it would never undo anything", async () => {
            // Regression: the late listener was accepted and then dropped
            // at COMMIT, leaving in-memory state built on an insert the
            // scope's rollback had undone.
            const harness = buildHarness();
            let lateRegistration: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    lateRegistration = (async () =>
                    {
                        await transaction.insert("insert inside the scope");
                        await new Promise((resolve) => setTimeout(resolve, 5));
                        recordUndo([], "too late");
                    })().then(() => null, (thrown: unknown) => thrown);

                    await new Promise((resolve) => setTimeout(resolve, 1));
                    throw new Error("the scope fails");
                }));

                const refusal = await lateRegistration;

                expect(refusal).toBeInstanceOf(SavepointScopeConflictError);
                expect((refusal as SavepointScopeConflictError).conflict).toBe("scope-ended");
            });

            expect(harness.texts()).toContain('rollback to savepoint "voltis_savepoint_1"');
        });

        test("a listener registered on an aborted session runs at the rollback still to come", async () => {
            const harness = buildHarness({
                configure: (fakeConnection) => fakeConnection.scriptFailureFor("doomed insert", uniqueViolation("doomed insert")),
            });
            const events: string[] = [];

            await failureOf(harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.insert("doomed insert"));
                recordUndo(events, "registered while aborted");
            }));

            expect(events).toEqual(["undo registered while aborted"]);
        });
    });
});
