import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionOptionsInvalidError } from "#voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { archive } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import {
    CapturingTransport,
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";

ensureTestLoggerBootstrapped();

/** A stream's own projection, scripted with more rows than one pull takes, so the stream stays open. */
const STREAM_PROJECTION_TEXT = "\"archive\".\"id\" as \"c0\"";

type ManualHarness = {
    readonly manager: DatabaseManager;
    readonly connection: DatabaseConnection;
    readonly openedConnections: readonly FakeDriverConnection[];
    textsOf(connectionIndex: number): readonly string[];
};

function buildHarness(
    scriptConnection?: (fakeConnection: FakeDriverConnection) => void,
    requestStateFactory?: () => DatabaseRequestState,
    executeLatencyMs?: number
): ManualHarness
{
    const database = FakeDatabase.create({
        fallbackApplicationName: "fallback-app",
        defaultResult: { rows: [{ answer: 1 }], affectedCount: 1 },
        ...(executeLatencyMs === undefined ? {} : { connectionOptions: { executeLatencyMs } }),
        ...(requestStateFactory === undefined ? {} : { requestStateFactory: requestStateFactory }),
    });

    if (scriptConnection !== undefined)
    {
        database.prepareEachConnection((fakeConnection) => scriptConnection(fakeConnection));
    }

    return {
        manager: database.manager,
        connection: database.manager.connection(),
        openedConnections: database.connections,
        textsOf: (connectionIndex: number): readonly string[] =>
            (database.connections[connectionIndex]?.executedStatements ?? []).map((statement) => statement.text),
    };
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();
    restoreLogger = installed.restore;

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("manual transactions — caller-owned settlement", () => {
    describe("the settle verbs", () => {
        test("begin/commit wraps the caller's statements and releases the connection", async () => {
            const harness = buildHarness();

            const manualTransaction = await harness.connection.beginTransaction();
            expect(manualTransaction.isSettled).toBe(false);

            await manualTransaction.insert("insert via the handle");
            await manualTransaction.commit();

            expect(manualTransaction.isSettled).toBe(true);
            expect(harness.textsOf(0)).toEqual(["begin", "insert via the handle", "commit"]);
            expect(harness.connection.stats().write.inUse).toBe(0);
        });

        test("rollback() undoes the span — same shape, rollback replacing commit", async () => {
            const harness = buildHarness();

            const manualTransaction = await harness.connection.beginTransaction();
            await manualTransaction.insert("insert to discard");
            await manualTransaction.rollback();

            expect(manualTransaction.isSettled).toBe(true);
            expect(harness.textsOf(0)).toEqual(["begin", "insert to discard", "rollback"]);
        });

        test("settlement is exactly-once in both directions — the second settle throws naming how the handle ended, and logs NOTHING", async () => {
            // Regression: the settle paths once fed the exactly-once
            // guard's refusal through their wire-failure handling — a
            // rollback() after commit logged a false "ROLLBACK failed —
            // evicted" warning for a connection that was never held. A
            // guard refusal is a caller error and must propagate silent
            // and clean.
            const capturedLogs = captureLogs();
            const harness = buildHarness();

            const committedTransaction = await harness.connection.beginTransaction();
            await committedTransaction.commit();

            let rollbackAfterCommit: unknown = null;
            try
            {
                await committedTransaction.rollback();
            }
            catch (thrown)
            {
                rollbackAfterCommit = thrown;
            }

            expect(rollbackAfterCommit).toBeInstanceOf(TransactionSettledError);
            expect((rollbackAfterCommit as TransactionSettledError).settledOutcome).toBe("committed");
            expect((rollbackAfterCommit as TransactionSettledError).work).toBe("handle use");

            const rolledBackTransaction = await harness.connection.beginTransaction();
            await rolledBackTransaction.rollback();

            let commitAfterRollback: unknown = null;
            try
            {
                await rolledBackTransaction.commit();
            }
            catch (thrown)
            {
                commitAfterRollback = thrown;
            }

            expect(commitAfterRollback).toBeInstanceOf(TransactionSettledError);
            expect((commitAfterRollback as TransactionSettledError).settledOutcome).toBe("rolled back");
            expect((commitAfterRollback as TransactionSettledError).work).toBe("handle use");

            await log().flush();
            expect(capturedLogs.records().filter((record) => record.levelName === "WARN")).toHaveLength(0);
        });

        test("commit() on an ABORTED transaction is refused with the original cause — a commit that silently rolls back would lie", async () => {
            const harness = buildHarness();
            const manualTransaction = await harness.connection.beginTransaction();
            const scriptedUniqueViolation = new QueryExecutionError(
                "duplicate key value violates unique constraint",
                { sqlState: "23505", sql: "doomed insert", parameterCount: 0 }
            );
            harness.openedConnections[0]?.scriptFailureFor("doomed insert", scriptedUniqueViolation);

            // The insert fails with the scripted violation itself, which
            // aborts the transaction.
            const insertFailure = await FailureCapture.rejection(() => manualTransaction.insert("doomed insert"), QueryExecutionError);

            expect(insertFailure).toBe(scriptedUniqueViolation);

            let commitRefusal: unknown = null;
            try
            {
                await manualTransaction.commit();
            }
            catch (thrown)
            {
                commitRefusal = thrown;
            }

            expect(commitRefusal).toBeInstanceOf(TransactionAbortedError);
            expect(((commitRefusal as TransactionAbortedError).cause as QueryExecutionError).sqlState).toBe("23505");

            // rollback() is always valid — and the right call — after a
            // failure; the handle settles cleanly.
            await manualTransaction.rollback();
            expect(manualTransaction.isSettled).toBe(true);
        });

        test("an abort landing while the manual COMMIT waits in the queue converts it to rollback — the handle settles honestly", async () => {
            // The concurrent sibling of the refusal above: here the
            // failing statement is still QUEUED when commit() is
            // called (its 10ms latency guarantees it), so the abort
            // lands after the settler's synchronous guard and only the
            // terminal link's re-check can stop the COMMIT. Past that
            // point the transaction IS rolled back — so unlike the
            // synchronous refusal, a later rollback() is told the
            // outcome rather than offered a second settlement.
            const harness = buildHarness(undefined, undefined, 10);
            const manualTransaction = await harness.connection.beginTransaction();
            harness.openedConnections[0]?.scriptFailureFor("update raced against commit", new QueryExecutionError(
                "division by zero",
                { sqlState: "22012", sql: "update raced against commit", parameterCount: 0 }
            ));

            // Fired, not awaited — both settle arms handled so the
            // rejection stays owned by this test.
            const abandonedOutcome = manualTransaction
                .update("update raced against commit")
                .then(() => null, (reason: unknown) => reason);

            let commitRefusal: unknown = null;
            try
            {
                await manualTransaction.commit();
            }
            catch (thrown)
            {
                commitRefusal = thrown;
            }

            expect(commitRefusal).toBeInstanceOf(TransactionAbortedError);
            expect(((commitRefusal as TransactionAbortedError).cause as QueryExecutionError).sqlState).toBe("22012");
            expect(await abandonedOutcome).toBeInstanceOf(QueryExecutionError);

            // ROLLBACK went in COMMIT's place, and the handle is spent.
            expect(harness.textsOf(0)).toEqual(["begin", "update raced against commit", "rollback"]);
            expect(manualTransaction.isSettled).toBe(true);

            let rollbackRefusal: unknown = null;
            try
            {
                await manualTransaction.rollback();
            }
            catch (thrown)
            {
                rollbackRefusal = thrown;
            }
            expect(rollbackRefusal).toBeInstanceOf(TransactionSettledError);
            expect((rollbackRefusal as TransactionSettledError).settledOutcome).toBe("rolled back");
        });

        test("a spent handle reports HOW it settled even when the transaction had aborted first — settled outranks aborted", async () => {
            // Regression: the manual commit guard once checked the
            // aborted state before the settled one, so a stray second
            // commit() after an aborted-then-rolled-back transaction
            // reported TransactionAbortedError — whose message advises
            // callback-path remedies — instead of naming the
            // settlement that already happened.
            const harness = buildHarness();
            const manualTransaction = await harness.connection.beginTransaction();
            const scriptedUniqueViolation = new QueryExecutionError(
                "duplicate key value violates unique constraint",
                { sqlState: "23505", sql: "doomed insert", parameterCount: 0 }
            );
            harness.openedConnections[0]?.scriptFailureFor("doomed insert", scriptedUniqueViolation);

            // The insert fails with the scripted violation itself, which
            // aborts the transaction.
            const insertFailure = await FailureCapture.rejection(() => manualTransaction.insert("doomed insert"), QueryExecutionError);

            expect(insertFailure).toBe(scriptedUniqueViolation);

            await manualTransaction.rollback();

            let staleCommit: unknown = null;
            try
            {
                await manualTransaction.commit();
            }
            catch (thrown)
            {
                staleCommit = thrown;
            }

            expect(staleCommit).toBeInstanceOf(TransactionSettledError);
            expect((staleCommit as TransactionSettledError).settledOutcome).toBe("rolled back");
            expect(staleCommit).not.toBeInstanceOf(TransactionAbortedError);
        });

        test("a rollback() whose ROLLBACK statement fails on the wire still runs the afterRollback hooks before rethrowing", async () => {
            // Regression: the manual rollback path once dropped the
            // afterRollback queue on a wire failure while the callback
            // path ran it — same verb, same failure, two outcomes. The
            // transaction ends rolled back either way (the corpse is
            // evicted and the server rolls back with the session), so
            // compensation hooks keep their claim to run.
            const capturedLogs = captureLogs();
            const harness = buildHarness((fakeConnection) =>
            {
                fakeConnection.scriptFailureFor("rollback", new QueryExecutionError(
                    "the rollback statement was refused",
                    { sqlState: "XX000", sql: "rollback", parameterCount: 0 }
                ));
            });
            const hookRuns: string[] = [];

            const manualTransaction = await harness.connection.beginTransaction();
            manualTransaction.afterRollback(() => { hookRuns.push("afterRollback"); });
            // The insert text must not contain the scripted "rollback"
            // fragment — the fake matches by substring, first wins.
            await manualTransaction.insert("work before the failed terminal");

            let observedFailure: unknown = null;
            try
            {
                await manualTransaction.rollback();
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }
            await log().flush();

            expect(observedFailure).toBeInstanceOf(QueryExecutionError);
            expect((observedFailure as QueryExecutionError).sqlState).toBe("XX000");
            expect(hookRuns).toEqual(["afterRollback"]);
            expect(capturedLogs.records().some(
                (record) => record.levelName === "WARN" && record.message.includes("ROLLBACK on 'primary' failed")
            )).toBe(true);
        });

        test("commit() on a connection the driver declared dead is never sent — the handle settles rolled back, its afterRollback hooks run, and nothing is reported ambiguous", async () => {
            // A COMMIT that never reached a server cannot have committed
            // anything, so the manual verb settles a certain rollback,
            // exactly as the callback path does.
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const hookRuns: string[] = [];

            const manualTransaction = await harness.connection.beginTransaction();
            manualTransaction.afterCommit(() => { hookRuns.push("afterCommit"); });
            manualTransaction.afterRollback(() => { hookRuns.push("afterRollback"); });
            await manualTransaction.insert("work before the death");
            harness.openedConnections[0]?.simulateDeath();

            await FailureCapture.rejection(() => manualTransaction.commit(), ConnectionLostError);
            await log().flush();

            const settledRefusal = await FailureCapture.rejection(() => manualTransaction.rollback(), TransactionSettledError);

            expect(harness.textsOf(0)).toEqual(["begin", "work before the death"]);
            expect(hookRuns).toEqual(["afterRollback"]);
            expect(manualTransaction.isSettled).toBe(true);
            expect(settledRefusal.settledOutcome).toBe("rolled back");
            expect(capturedLogs.records().some((record) => record.message.includes("outcome is UNKNOWN"))).toBe(false);
            expect(harness.connection.stats().write).toMatchObject({ inUse: 0, evictedTotal: 1 });
        });

        test("a failure while arming the leak net settles the just-begun transaction — the connection is rolled back and released, never leaked", async () => {
            // Regression: the region between a successful BEGIN and the
            // returned handle was unprotected — a leak-net registration
            // failure (a store disposed mid-resolve, a container shut
            // down mid-request) rejected beginTransaction() with the
            // transaction open on the server and the only settling
            // handle discarded as garbage.
            const armingFailure = new Error("the request state factory is broken");
            const harness = buildHarness(undefined, () =>
            {
                throw armingFailure;
            });

            let observedFailure: unknown = null;
            await runInTestRequestScope(async () =>
            {
                try
                {
                    await harness.connection.beginTransaction();
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }
            });

            expect(observedFailure).toBe(armingFailure);
            expect(harness.textsOf(0)).toEqual(["begin", "rollback"]);
            expect(harness.connection.stats().write.inUse).toBe(0);
        });

        test("beginTransaction() while a transaction is ambiently active on the connection is refused with the composition teaching", async () => {
            const harness = buildHarness();

            let refusal: unknown = null;
            await harness.connection.transaction(async () =>
            {
                try
                {
                    await harness.connection.beginTransaction();
                }
                catch (thrown)
                {
                    refusal = thrown;
                }
            });

            expect(refusal).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((refusal as TransactionOptionsInvalidError).message).toContain("never nests");
            expect((refusal as TransactionOptionsInvalidError).message).toContain("savepoint");
        });
    });

    describe("the request-settlement leak net, end to end", () => {
        test("a handle still open when its request's store disposes is rolled back, released, and reported with its age", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                const leakedTransaction = await harness.connection.beginTransaction();
                await leakedTransaction.insert("work the leak abandons");
                // Deliberately NOT settled — the handler "returns" here.
            }, { store });

            // The kernel's settle: disposing the store fires the net.
            store.dispose({ outcome: "completed" });

            // The sweep's rollback is fire-and-forget — give it a turn.
            await new Promise((resolve) => setTimeout(resolve, 10));
            await log().flush();

            expect(harness.textsOf(0)).toEqual(["begin", "work the leak abandons", "rollback"]);
            expect(harness.connection.stats().write.inUse).toBe(0);

            const leakWarnings = capturedLogs.records().filter(
                (record) => record.message.includes("still open when its request settled")
            );
            expect(leakWarnings).toHaveLength(1);
            expect(leakWarnings[0]?.levelName).toBe("WARN");
            expect(leakWarnings[0]?.context["connection"]).toBe("primary");
            expect(typeof leakWarnings[0]?.context["openForMs"]).toBe("number");
        });

        test("a leaked handle still holding its own open stream is swept cleanly — settlement closes the stream before the rollback, so the stream needs no entry in the net", async () => {
            // A stream inside a transaction never registers with the
            // request's net: its connection is the transaction's. The
            // sweep rolls the transaction back through the ordinary settle
            // path, which takes the stream's slot before sending ROLLBACK,
            // so the session never refuses the rollback for the open stream.
            const capturedLogs = captureLogs();
            const harness = buildHarness((fakeConnection) =>
            {
                fakeConnection.scriptResultFor(STREAM_PROJECTION_TEXT, {
                    rows: [{ c0: 1 }, { c0: 2 }],
                    affectedCount: 2,
                    columnNames: ["c0"],
                });
            });
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                const leakedTransaction = await harness.connection.beginTransaction();
                const abandonedStream = leakedTransaction.from(archive).select(archive.id).stream({ batchSize: 1 });

                await abandonedStream.next();
                // Deliberately neither the stream nor the handle is ended.
            }, { store });

            store.dispose({ outcome: "completed" });
            await new Promise((resolve) => setTimeout(resolve, 10));
            await log().flush();

            // The cursor open is not an executed statement, so the
            // rollback follows the begin directly.
            expect(harness.openedConnections[0]?.openedCursors[0]?.isClosed).toBe(true);
            expect(harness.textsOf(0)).toEqual(["begin", "rollback"]);
            expect(harness.connection.stats().write.inUse).toBe(0);

            const warnings = capturedLogs.records()
                .filter((record) => record.levelName === "WARN")
                .map((record) => record.message);

            // One request-settlement leak, and it is the transaction's —
            // the net's own stream sweep never saw this stream.
            expect(warnings.filter((message) => message.includes("still open when its request settled"))).toEqual([
                expect.stringContaining("A manual transaction on 'primary'"),
            ]);
            expect(warnings.some(
                (message) => message.includes("still open when the transaction reached its own commit or rollback")
            )).toBe(true);
            expect(warnings.some((message) => message.includes("failed"))).toBe(false);
        });

        test("a handle settled before the request ends draws no warning — the net only reports leaks", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                const settledTransaction = await harness.connection.beginTransaction();
                await settledTransaction.insert("settled work");
                await settledTransaction.commit();
            }, { store });

            store.dispose({ outcome: "completed" });
            await new Promise((resolve) => setTimeout(resolve, 10));
            await log().flush();

            expect(harness.textsOf(0)).toEqual(["begin", "settled work", "commit"]);
            expect(capturedLogs.records().filter(
                (record) => record.message.includes("still open when its request settled")
            )).toHaveLength(0);
        });

        test("a leaked handle on an announced-dead connection sweeps cleanly — the settle-safety skip means no rollback is sent and only the leak warning fires", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                const leakedTransaction = await harness.connection.beginTransaction();
                await leakedTransaction.insert("work before the death");
                // An ANNOUNCED death: the driver's death channel marks
                // the pooled connection dead immediately, so the sweep's
                // settle path knows there is no session to roll back.
                harness.openedConnections[0]?.simulateDeath();
            }, { store });

            expect(() => store.dispose({ outcome: "completed" })).not.toThrow();
            await new Promise((resolve) => setTimeout(resolve, 10));
            await log().flush();

            expect(harness.textsOf(0)).toEqual(["begin", "work before the death"]);

            const sweepWarnings = capturedLogs.records()
                .filter((record) => record.levelName === "WARN")
                .map((record) => record.message);
            expect(sweepWarnings.some((message) => message.includes("still open when its request settled"))).toBe(true);
            expect(sweepWarnings.some((message) => message.includes("failed"))).toBe(false);
        });

        test("a sweep rollback that itself fails logs the failure warnings — the corpse is reported, never an unhandled rejection", async () => {
            const capturedLogs = captureLogs();
            // An UNANNOUNCED failure: the connection still looks alive,
            // so the sweep genuinely sends ROLLBACK — and the statement
            // itself fails.
            const harness = buildHarness((fakeConnection) =>
            {
                fakeConnection.scriptFailureFor("rollback", new QueryExecutionError(
                    "the rollback statement was refused",
                    { sqlState: "XX000", sql: "rollback", parameterCount: 0 }
                ));
            });
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                const leakedTransaction = await harness.connection.beginTransaction();
                await leakedTransaction.insert("work before the leak");
            }, { store });

            expect(() => store.dispose({ outcome: "completed" })).not.toThrow();
            await new Promise((resolve) => setTimeout(resolve, 10));
            await log().flush();

            // The rollback WAS attempted — the fake records the attempt.
            expect(harness.textsOf(0)).toEqual(["begin", "work before the leak", "rollback"]);

            const sweepWarnings = capturedLogs.records()
                .filter((record) => record.levelName === "WARN")
                .map((record) => record.message);
            expect(sweepWarnings.some((message) => message.includes("still open when its request settled"))).toBe(true);
            // Both failure reports land: the settle path's eviction warn…
            expect(sweepWarnings.some((message) => message.includes("ROLLBACK on 'primary' failed"))).toBe(true);
            // …and the sweep's own catch, which kept the rejection out
            // of the unhandled channel.
            expect(sweepWarnings.some((message) => message.includes("Rolling back the leaked manual transaction"))).toBe(true);
        });

        test("frameless work registers nothing and still transacts — the net is a request-scoped convenience, not a precondition", async () => {
            const harness = buildHarness();

            const framelessTransaction = await harness.connection.beginTransaction();
            await framelessTransaction.insert("frameless work");
            await framelessTransaction.commit();

            expect(harness.textsOf(0)).toEqual(["begin", "frameless work", "commit"]);
        });
    });
});
