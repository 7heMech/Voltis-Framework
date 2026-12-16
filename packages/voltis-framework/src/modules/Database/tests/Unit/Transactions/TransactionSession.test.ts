import { afterEach, describe, expect, test } from "bun:test";

import { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { ConnectionPool } from "#voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "#voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import { PooledConnectionState } from "#voltis/modules/Database/Types/PooledConnectionState";
import { ProgrammedConnectionFactory } from "#voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { SavepointScopeContext } from "#voltis/modules/Database/Transactions/SavepointScopeContext";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { TransactionStreamOpenError } from "#voltis/modules/Database/Errors/TransactionStreamOpenError";
import { TransactionRunnerTestFactory } from "#voltis/modules/Testing/Internal/Database/TransactionRunnerTestFactory";
import {
    CapturingTransport,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnectionOptions } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { StatementDescription } from "#voltis/modules/Database/Query/Execution/Types/StatementDescription";
import type { TransactionStatementContext } from "#voltis/modules/Database/Types/TransactionStatementContext";

const POOL_CONFIG_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "session-unit.internal",
    database: "app_db",
    username: "app_user",
};

type SessionHarness = {
    readonly session: TransactionSession;
    readonly fakeConnection: FakeDriverConnection;
    readonly pooledConnection: PooledConnection;
    executedTexts(): readonly string[];
};

function buildSessionHarness(options: {
    readonly slowQueryThresholdMs?: number | null;
    readonly connectionOptions?: FakeDriverConnectionOptions;
} = {}): SessionHarness
{
    const fakeConnection = new FakeDriverConnection(options.connectionOptions);
    fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: 1 });

    const pooledConnection = new PooledConnection(fakeConnection, 0);
    const factory = new ProgrammedConnectionFactory();
    const pool = new ConnectionPool(
        "session-unit",
        ConnectionSide.Write,
        ConnectionSideConfigMerger.resolvePoolConfig(POOL_CONFIG_ENTRY, ConnectionSide.Write),
        factory.factory,
        () => undefined
    );

    const session = new TransactionSession({
        connectionName: "session-unit",
        pool,
        pooledConnection,
        side: ConnectionSide.Write,
        beginModes: {
            isolation: null,
            readOnly: false,
            deferrable: false,
            statementTimeoutMs: null,
            lockTimeoutMs: null,
            idleInTransactionTimeoutMs: null,
        },
        afterCommitHookFailureMode: AfterCommitHookFailureMode.Log,
        slowQueryThresholdMs: options.slowQueryThresholdMs ?? null,
        runner: TransactionRunnerTestFactory.forWritePool("session-unit", pool),
    });

    return {
        session,
        fakeConnection,
        pooledConnection,
        executedTexts: (): readonly string[] => fakeConnection.executedStatements.map((statement) => statement.text),
    };
}

function statement(text: string): CompiledStatement
{
    return { text, parameters: [] };
}

function guardedContext(overrides: Partial<TransactionStatementContext> = {}): TransactionStatementContext
{
    return {
        sqlForLog: overrides.sqlForLog ?? "select 1",
        parameterCount: overrides.parameterCount ?? 0,
        overriddenPinnedSide: overrides.overriddenPinnedSide ?? null,
        guard: overrides.guard ?? "guarded",
        countsTowardStatementTotal: overrides.countsTowardStatementTotal ?? true,
    };
}

function queryFailure(fragmentText: string): QueryExecutionError
{
    return new QueryExecutionError(
        "scripted failure",
        { sqlState: "23505", sql: fragmentText, parameterCount: 0 }
    );
}

function streamDescription(): StatementDescription
{
    return { sql: "select id from users", parameterCount: 0 };
}

/** The stream as the session sees it — what matters is being TOLD its cursor is gone. */
function recordingStream(): OpenStream & { readonly dropCount: number }
{
    let dropCount = 0;

    return {
        connectionName: "session-unit",
        isOpen: true,
        statementDescription: streamDescription(),
        close: async (): Promise<void> => undefined,
        dropFetchedRows: (): void => { dropCount += 1; },
        get dropCount(): number
        {
            return dropCount;
        },
    };
}

/** Run work the session must refuse, and hand back the conflict it threw. */
function expectScopeConflict(work: () => unknown): SavepointScopeConflictError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        if (thrown instanceof SavepointScopeConflictError)
        {
            return thrown;
        }

        throw thrown;
    }

    throw new Error("expected a SavepointScopeConflictError, but the work was accepted");
}

/** Run work a settled session must refuse, and hand back the refusal it threw. */
function expectSettledRefusal(work: () => unknown): TransactionSettledError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        if (thrown instanceof TransactionSettledError)
        {
            return thrown;
        }

        throw thrown;
    }

    throw new Error("expected a TransactionSettledError, but the work was accepted");
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();
    restoreLogger = installed.restore;
    log().setLevel(LogLevel.DEBUG);

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("TransactionSession", () => {
    describe("the serialised execution queue", () => {
        test("statements run one at a time, in arrival order — Promise.all cannot overtake on one session", async () => {
            // The discriminating assertion is the SNAPSHOT inside each
            // completion: the fake records a statement at execute()
            // call time, so under a serialised queue the first
            // completion sees exactly its own text — a later statement
            // has not been SENT yet. An unserialised implementation
            // fires all three execute() calls up front, so the first
            // completion would already see all three texts (and with
            // equal latencies the completion order alone would still
            // read FIFO — which is why order assertions cannot catch
            // the regression by themselves).
            const harness = buildSessionHarness({ connectionOptions: { executeLatencyMs: 5 } });
            const executedTextsAtEachCompletion: string[][] = [];

            await Promise.all([
                harness.session.executeStatement(statement("first"), guardedContext())
                    .then(() => executedTextsAtEachCompletion.push([...harness.executedTexts()])),
                harness.session.executeStatement(statement("second"), guardedContext())
                    .then(() => executedTextsAtEachCompletion.push([...harness.executedTexts()])),
                harness.session.executeStatement(statement("third"), guardedContext())
                    .then(() => executedTextsAtEachCompletion.push([...harness.executedTexts()])),
            ]);

            expect(executedTextsAtEachCompletion).toEqual([
                ["first"],
                ["first", "second"],
                ["first", "second", "third"],
            ]);
        });

        test("a statement queued behind a failure aborts with the TYPED error at its own execution — and never reaches the driver", async () => {
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor("first", queryFailure("first"));

            const [firstOutcome, secondOutcome] = await Promise.allSettled([
                harness.session.executeStatement(statement("first"), guardedContext()),
                harness.session.executeStatement(statement("second"), guardedContext()),
            ]);

            expect(firstOutcome.status).toBe("rejected");
            expect((firstOutcome as PromiseRejectedResult).reason).toBeInstanceOf(QueryExecutionError);

            // The second statement was queued while the session was
            // healthy; only the execution-time re-check can see the
            // predecessor's failure — and it must answer with the typed
            // aborted error carrying the ORIGINAL failure, never by
            // running against the server's 25P02 state.
            expect(secondOutcome.status).toBe("rejected");
            const abortedRejection = (secondOutcome as PromiseRejectedResult).reason;
            expect(abortedRejection).toBeInstanceOf(TransactionAbortedError);
            expect((abortedRejection as TransactionAbortedError).cause).toBeInstanceOf(QueryExecutionError);
            expect(harness.executedTexts()).toEqual(["first"]);
        });
    });

    describe("guards and their honesty", () => {
        test("an aborted session refuses new guarded work with the original failure as cause", async () => {
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor("boom", queryFailure("boom"));

            await expect(harness.session.executeStatement(statement("boom"), guardedContext())).rejects.toBeInstanceOf(QueryExecutionError);

            expect(harness.session.isAborted).toBe(true);
            expect(() => harness.session.executeStatement(statement("after"), guardedContext()))
                .toThrow(TransactionAbortedError);
        });

        test("the recovery guard bypasses ABORTED — rollback-to-savepoint is exactly the statement Postgres permits there — but never SETTLED", async () => {
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor("boom", queryFailure("boom"));

            await expect(harness.session.executeStatement(statement("boom"), guardedContext())).rejects.toBeInstanceOf(QueryExecutionError);

            await harness.session.executeStatement(
                statement("rollback to savepoint recovery_probe"),
                guardedContext({ guard: "recovery", countsTowardStatementTotal: false })
            );
            expect(harness.executedTexts()).toEqual(["boom", "rollback to savepoint recovery_probe"]);

            await harness.session.settleWith(null, "rolled back");

            const refusal = expectSettledRefusal(() => harness.session.executeStatement(
                statement("too late"),
                guardedContext({ guard: "recovery" })
            ));

            expect([refusal.work, refusal.settledOutcome]).toEqual(["handle use", "rolled back"]);
        });

        test("clearing the aborted state after savepoint recovery restores the session — but a connection-class doom stays", async () => {
            const recoverableHarness = buildSessionHarness();
            recoverableHarness.fakeConnection.scriptFailureFor("boom", queryFailure("boom"));
            await expect(recoverableHarness.session.executeStatement(statement("boom"), guardedContext()))
                .rejects.toBeInstanceOf(QueryExecutionError);

            recoverableHarness.session.clearAbortedStateAfterSavepointRecovery();
            expect(recoverableHarness.session.isAborted).toBe(false);
            await recoverableHarness.session.executeStatement(statement("healthy again"), guardedContext());

            const doomedHarness = buildSessionHarness();
            doomedHarness.fakeConnection.simulateDeath();
            await expect(doomedHarness.session.executeStatement(statement("anything"), guardedContext()))
                .rejects.toBeInstanceOf(ConnectionLostError);

            doomedHarness.session.clearAbortedStateAfterSavepointRecovery();
            expect(doomedHarness.session.hasConnectionClassAbort).toBe(true);
            expect(() => doomedHarness.session.executeStatement(statement("still doomed"), guardedContext()))
                .toThrow(TransactionAbortedError);
        });

        test("a connection-class failure marks the pooled connection dead so the release path evicts the corpse", async () => {
            const harness = buildSessionHarness();
            harness.fakeConnection.simulateDeath();

            await expect(harness.session.executeStatement(statement("anything"), guardedContext()))
                .rejects.toBeInstanceOf(ConnectionLostError);

            expect(harness.pooledConnection.state).toBe(PooledConnectionState.Dead);
        });
    });

    describe("settlement", () => {
        test("settling is exactly-once — the second settle throws naming how the first ended", async () => {
            const harness = buildSessionHarness();

            await harness.session.settleWith(statement("commit"), "committed");

            let secondSettle: unknown = null;
            try
            {
                harness.session.settleWith(statement("rollback"), "rolled back");
            }
            catch (thrown)
            {
                secondSettle = thrown;
            }

            expect(secondSettle).toBeInstanceOf(TransactionSettledError);
            expect((secondSettle as TransactionSettledError).settledOutcome).toBe("committed");
            expect((secondSettle as TransactionSettledError).work).toBe("handle use");
        });

        test("a null terminal statement settles WITHOUT touching the driver — the connection-loss skip path", async () => {
            const harness = buildSessionHarness();

            await harness.session.settleWith(null, "rolled back");

            expect(harness.session.isSettled).toBe(true);
            expect(harness.executedTexts()).toEqual([]);
        });

        test("work already queued when settlement starts still runs BEFORE the terminal statement — arrival order is the contract", async () => {
            const harness = buildSessionHarness({ connectionOptions: { executeLatencyMs: 5 } });

            const queuedStatement = harness.session.executeStatement(statement("queued before settle"), guardedContext());
            const settlement = harness.session.settleWith(statement("commit"), "committed");

            await Promise.all([queuedStatement, settlement]);

            expect(harness.executedTexts()).toEqual(["queued before settle", "commit"]);
        });

        test("work enqueued AFTER settlement starts is refused up front — it must never race the terminal statement", async () => {
            const harness = buildSessionHarness();
            const settlement = harness.session.settleWith(statement("commit"), "committed");

            expect(expectSettledRefusal(() => harness.session.executeStatement(statement("too late"), guardedContext())).work)
                .toBe("handle use");

            await settlement;
            expect(harness.executedTexts()).toEqual(["commit"]);
        });

        test("a failed terminal statement marks the connection dead and relabels the outcome to 'rolled back' — the server's own answer to a failed COMMIT", async () => {
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor("commit", queryFailure("commit"));

            await expect(harness.session.settleWith(statement("commit"), "committed"))
                .rejects.toBeInstanceOf(QueryExecutionError);

            expect(harness.pooledConnection.state).toBe(PooledConnectionState.Dead);

            let lateUse: unknown = null;
            try
            {
                harness.session.executeStatement(statement("after failed commit"), guardedContext());
            }
            catch (thrown)
            {
                lateUse = thrown;
            }
            expect(lateUse).toBeInstanceOf(TransactionSettledError);
            expect((lateUse as TransactionSettledError).settledOutcome).toBe("rolled back");
            expect((lateUse as TransactionSettledError).work).toBe("handle use");
        });

        test("a terminal statement lost to the CONNECTION reports through the aborted guard — the honest story for the commit ambiguity", async () => {
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor(
                "commit",
                new ConnectionLostError("postgres://fake:***@fake-host:5432/fake_database", "socket vanished mid-commit")
            );

            await expect(harness.session.settleWith(statement("commit"), "committed"))
                .rejects.toBeInstanceOf(ConnectionLostError);

            // "It rolled back" would be a lie here — nobody knows. The
            // connection-class guard outranks the settled one, so late
            // use reads as aborted-by-connection-loss instead.
            let lateUse: unknown = null;
            try
            {
                harness.session.executeStatement(statement("after lost commit"), guardedContext());
            }
            catch (thrown)
            {
                lateUse = thrown;
            }
            expect(lateUse).toBeInstanceOf(TransactionAbortedError);
            expect((lateUse as TransactionAbortedError).cause).toBeInstanceOf(ConnectionLostError);
        });

        test("the bound settled-cleanup runs exactly once, on success and failure paths alike", async () => {
            const cleanHarness = buildSessionHarness();
            let cleanRunCount = 0;
            cleanHarness.session.bindSettledCleanup(() => { cleanRunCount += 1; });
            await cleanHarness.session.settleWith(statement("commit"), "committed");
            expect(cleanRunCount).toBe(1);

            const failingHarness = buildSessionHarness();
            failingHarness.fakeConnection.scriptFailureFor("commit", queryFailure("commit"));
            let failingCleanRunCount = 0;
            failingHarness.session.bindSettledCleanup(() => { failingCleanRunCount += 1; });
            await expect(failingHarness.session.settleWith(statement("commit"), "committed")).rejects.toBeInstanceOf(QueryExecutionError);
            expect(failingCleanRunCount).toBe(1);
        });

        test("marking a failed begin recipe evicts the possibly-in-transaction connection", () => {
            const harness = buildSessionHarness();

            harness.session.markConnectionDeadForFailedBegin(queryFailure("set_config"));

            expect(harness.pooledConnection.state).toBe(PooledConnectionState.Dead);
            expect(harness.session.isAborted).toBe(true);
        });

        test("an abort landing while COMMIT waits in the queue converts the terminal to ROLLBACK — commit is never sent to an aborted session", async () => {
            // Regression: the commit refusal used to live only in the
            // settler's synchronous guard, checked BEFORE the terminal
            // was queued. A statement still queued at that point aborts
            // the session afterwards, and Postgres answers COMMIT in an
            // aborted block with a SILENT rollback — no error — so the
            // session would have reported committed for discarded work.
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor("insert that aborts the queue", queryFailure("insert that aborts the queue"));

            // Enqueued but NOT awaited: still queued — and the session
            // still un-aborted — when settlement is requested on the
            // very next synchronous line.
            const abandonedStatement = harness.session.executeStatement(
                statement("insert that aborts the queue"),
                guardedContext()
            );
            const settlement = harness.session.settleWith(
                statement("commit"),
                "committed",
                statement("rollback")
            );

            await expect(abandonedStatement).rejects.toBeInstanceOf(QueryExecutionError);

            let settleRefusal: unknown = null;
            try
            {
                await settlement;
            }
            catch (thrown)
            {
                settleRefusal = thrown;
            }
            expect(settleRefusal).toBeInstanceOf(TransactionAbortedError);
            expect((settleRefusal as TransactionAbortedError).cause).toBeInstanceOf(QueryExecutionError);

            // ROLLBACK went in COMMIT's place; the connection stays
            // healthy (the rollback succeeded on the wire).
            expect(harness.executedTexts()).toEqual(["insert that aborts the queue", "rollback"]);
            expect(harness.session.settledOutcome).toBe("rolled back");
            expect(harness.pooledConnection.state).not.toBe(PooledConnectionState.Dead);
        });

        test("when the replacement ROLLBACK itself fails on the wire, the abort still owns the outcome — the wire failure is warned and the corpse marked dead", async () => {
            const capturedLogs = captureLogs();
            log().setLevel(LogLevel.DEBUG);
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor("insert that aborts the queue", queryFailure("insert that aborts the queue"));
            harness.fakeConnection.scriptFailureFor("rollback", queryFailure("rollback"));

            const abandonedStatement = harness.session.executeStatement(
                statement("insert that aborts the queue"),
                guardedContext()
            );
            const settlement = harness.session.settleWith(
                statement("commit"),
                "committed",
                statement("rollback")
            );

            await expect(abandonedStatement).rejects.toBeInstanceOf(QueryExecutionError);

            let settleRefusal: unknown = null;
            try
            {
                await settlement;
            }
            catch (thrown)
            {
                settleRefusal = thrown;
            }
            expect(settleRefusal).toBeInstanceOf(TransactionAbortedError);
            expect((settleRefusal as TransactionAbortedError).cause).toBeInstanceOf(QueryExecutionError);
            expect(((settleRefusal as TransactionAbortedError).cause as QueryExecutionError).sql)
                .toBe("insert that aborts the queue");

            expect(harness.pooledConnection.state).toBe(PooledConnectionState.Dead);

            await log().flush();
            const replacementWarn = capturedLogs.records().find(
                (record) => record.message.includes("ROLLBACK sent in COMMIT's place")
            );
            expect(replacementWarn?.levelName).toBe("WARN");
        });
    });

    describe("bookkeeping the runner reads", () => {
        test("savepoint names are monotonic per session and spelt in full", () => {
            const harness = buildSessionHarness();

            const outerScope = harness.session.openSavepointScope();
            const innerScope = SavepointScopeContext.run(harness.session, outerScope, () => harness.session.openSavepointScope());
            harness.session.closeSavepointScope(innerScope, "released");
            harness.session.closeSavepointScope(outerScope, "released");
            const laterScope = harness.session.openSavepointScope();

            expect([outerScope, innerScope, laterScope].map((scope) => scope.savepointName))
                .toEqual(["voltis_savepoint_1", "voltis_savepoint_2", "voltis_savepoint_3"]);
        });

        test("the scope stack: a scope opens as the innermost, inside the scope it was opened from, and leaves the stack when it ends", () => {
            const harness = buildSessionHarness();

            expect(harness.session.savepointDepth).toBe(0);
            expect(harness.session.outermostOpenScope).toBeNull();

            const outerScope = harness.session.openSavepointScope();
            const innerScope = SavepointScopeContext.run(harness.session, outerScope, () => harness.session.openSavepointScope());

            expect(harness.session.savepointDepth).toBe(2);
            expect(innerScope.parent).toBe(outerScope);
            expect(harness.session.outermostOpenScope).toBe(outerScope);
            expect(harness.session.openScopeInside(outerScope)).toBe(innerScope);

            harness.session.closeSavepointScope(innerScope, "released");

            expect(harness.session.savepointDepth).toBe(1);
            expect(innerScope.state).toBe("released");
            expect(harness.session.openScopeInside(outerScope)).toBeNull();
        });

        test("the statement total counts successful user statements only — control statements and failures stay out", async () => {
            const harness = buildSessionHarness();
            harness.fakeConnection.scriptFailureFor("fails", queryFailure("fails"));

            await harness.session.executeStatement(statement("user work"), guardedContext());
            await harness.session.executeStatement(
                statement("savepoint control"),
                guardedContext({ guard: "recovery", countsTowardStatementTotal: false })
            );
            await expect(harness.session.executeStatement(statement("fails"), guardedContext({ guard: "recovery" })))
                .rejects.toBeInstanceOf(QueryExecutionError);

            expect(harness.session.statementTotal).toBe(1);
        });

        test("hook queues refuse registration after settlement, and draining hands the queue over exactly once", async () => {
            const harness = buildSessionHarness();
            const firstHook = (): void => undefined;
            const secondHook = (): void => undefined;

            harness.session.queueAfterCommitHook(firstHook);
            harness.session.queueAfterCommitHook(secondHook);

            expect(harness.session.drainAfterCommitHooks()).toEqual([firstHook, secondHook]);
            expect(harness.session.drainAfterCommitHooks()).toEqual([]);

            await harness.session.settleWith(null, "rolled back");
            expect(expectSettledRefusal(() => harness.session.queueAfterCommitHook(() => undefined)).work).toBe("handle use");
            expect(expectSettledRefusal(() => harness.session.queueAfterRollbackHook(() => undefined)).work).toBe("handle use");
        });

        test("the handle binding is a loud two-step — reading an unbound handle fails rather than returning nothing", () => {
            const harness = buildSessionHarness();

            expect(() => harness.session.handle).toThrow("no bound handle");
        });
    });

    describe("observability and its redaction", () => {
        test("a slow statement warns with the statement text, the parameter COUNT, and inTransaction: true", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness({
                slowQueryThresholdMs: 1,
                connectionOptions: { executeLatencyMs: 10 },
            });

            await harness.session.executeStatement(
                statement("select pg_sleep(1)"),
                guardedContext({ sqlForLog: "select pg_sleep(1)", parameterCount: 2 })
            );
            await log().flush();

            const slowWarnings = capturedLogs.records().filter((record) => record.message.includes("Slow query"));
            expect(slowWarnings).toHaveLength(1);
            expect(slowWarnings[0]?.levelName).toBe("WARN");
            expect(slowWarnings[0]?.context["sql"]).toBe("select pg_sleep(1)");
            expect(slowWarnings[0]?.context["parameterCount"]).toBe(2);
            expect(slowWarnings[0]?.context["inTransaction"]).toBe(true);
        });

        test("a slow raw statement withholds its text — on that one path the text IS the values", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness({
                slowQueryThresholdMs: 1,
                connectionOptions: { executeLatencyMs: 10 },
            });
            const secretBearingText = "insert into tokens values ('sk_live_SENTINEL')";

            await harness.session.executeRawStatement(secretBearingText, { overriddenPinnedSide: null });
            await log().flush();

            const slowWarnings = capturedLogs.records().filter((record) => record.message.includes("Slow query"));
            expect(slowWarnings).toHaveLength(1);
            expect(slowWarnings[0]?.context["sql"]).toBe(TransactionSession.UNSAFE_RAW_SLOW_LOG_TEXT);
            expect(`${slowWarnings[0]?.message} ${JSON.stringify(slowWarnings[0]?.context)}`).not.toContain("sk_live_SENTINEL");
            expect(harness.fakeConnection.executedRawTexts).toEqual([secretBearingText]);
        });

        test("the FIRST disagreeing pin in a transaction warns with the statement fields; later ones log at debug", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness();

            await harness.session.executeStatement(
                statement("select 1 as first_probe"),
                guardedContext({ sqlForLog: "select 1 as first_probe", overriddenPinnedSide: ConnectionSide.Read })
            );
            await harness.session.executeStatement(
                statement("select 2 as second_probe"),
                guardedContext({ sqlForLog: "select 2 as second_probe", overriddenPinnedSide: ConnectionSide.Read })
            );
            await log().flush();

            const overrideReports = capturedLogs.records().filter(
                (record) => record.message.includes("-pinned statement inside the active transaction")
            );
            expect(overrideReports).toHaveLength(2);
            expect(overrideReports[0]?.levelName).toBe("WARN");
            expect(overrideReports[0]?.context["sql"]).toBe("select 1 as first_probe");
            expect(overrideReports[0]?.context["overriddenPin"]).toBe("read");
            expect(overrideReports[1]?.levelName).toBe("DEBUG");
        });

        test("a pin that AGREES with the session's side reports nothing — its statement ran exactly where the pin sent it", async () => {
            // Regression: the override report once fired for ANY pinned
            // statement joining ambiently, flooding read-side
            // transactions whose statements were pinned read.
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness();

            await harness.session.executeStatement(
                statement("select 1"),
                guardedContext({ overriddenPinnedSide: ConnectionSide.Write })
            );
            await log().flush();

            const overrideReports = capturedLogs.records().filter(
                (record) => record.message.includes("-pinned statement inside the active transaction")
            );
            expect(overrideReports).toHaveLength(0);
        });

        test("a raw statement's pin override substitutes the withheld-text constant in the warning", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness();

            await harness.session.executeRawStatement(
                "select 'raw override probe'",
                { overriddenPinnedSide: ConnectionSide.Read }
            );
            await log().flush();

            const overrideReports = capturedLogs.records().filter(
                (record) => record.message.includes("-pinned statement inside the active transaction")
            );
            expect(overrideReports).toHaveLength(1);
            expect(overrideReports[0]?.context["sql"]).toBe(TransactionSession.UNSAFE_RAW_SLOW_LOG_TEXT);
        });
    });

    describe("the stream slot", () => {
        test("one stream at a time: a second claim is refused rather than queued behind an iteration that may never end", () => {
            const harness = buildSessionHarness();

            harness.session.claimStreamSlot(streamDescription());

            expect(() => harness.session.claimStreamSlot(streamDescription())).toThrow(TransactionStreamOpenError);
            expect(harness.session.hasOpenStream).toBe(true);
        });

        test("a stale slot cannot clear its successor — only the holder releases the slot", () => {
            // A control statement takes the slot and a later stream
            // claims a fresh one; the first stream's release must not
            // then free the second stream's claim.
            const harness = buildSessionHarness();
            const staleSlot = harness.session.claimStreamSlot(streamDescription());

            harness.session.releaseStreamSlot(staleSlot);
            harness.session.claimStreamSlot(streamDescription());
            harness.session.releaseStreamSlot(staleSlot);

            expect(harness.session.hasOpenStream).toBe(true);
        });

        test("an ordinary statement is refused while the slot is held, and runs again once it is released", async () => {
            const harness = buildSessionHarness();
            const slot = harness.session.claimStreamSlot(streamDescription());

            expect(() => harness.session.executeStatement(statement("select 1"), guardedContext()))
                .toThrow(TransactionStreamOpenError);

            harness.session.releaseStreamSlot(slot);
            await harness.session.executeStatement(statement("select 1"), guardedContext());

            expect(harness.executedTexts()).toEqual(["select 1"]);
        });

        test("a savepoint boundary closes the cursor, tells the stream its rows are gone, and warns with the statement and its count", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness();
            const slot = harness.session.claimStreamSlot(streamDescription());
            const stream = recordingStream();

            slot.bindCursor(await harness.fakeConnection.openCursor(statement("select id from users"), 10));
            slot.bindStream(stream);

            await harness.session.closeOpenStreamBeforeControl();
            await log().flush();

            expect(harness.fakeConnection.openedCursors[0].isClosed).toBe(true);
            expect(stream.dropCount).toBe(1);
            expect(slot.wasClosedByControl).toBe(true);
            expect(harness.session.hasOpenStream).toBe(false);

            const [warning] = capturedLogs.records().filter((record) => record.message.includes("a savepoint boundary"));

            expect(warning.context).toMatchObject({ sql: "select id from users", parameterCount: 0 });
        });

        test("settlement closes an open stream too, naming the commit or rollback it reached", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness();
            const slot = harness.session.claimStreamSlot(streamDescription());

            slot.bindCursor(await harness.fakeConnection.openCursor(statement("select id from users"), 10));
            slot.bindStream(recordingStream());

            await harness.session.settleWith(statement("commit"), "committed");
            await log().flush();

            expect(harness.fakeConnection.openedCursors[0].isClosed).toBe(true);
            expect(capturedLogs.records().some(
                (record) => record.message.includes("its own commit or rollback")
            )).toBe(true);
        });

        test("a cursor close that FAILS marks the connection dead — it is never returned with a live cursor on it", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness();

            harness.fakeConnection.scriptCursorCloseFailure(new Error("the portal close failed"));

            const slot = harness.session.claimStreamSlot(streamDescription());

            slot.bindCursor(await harness.fakeConnection.openCursor(statement("select id from users"), 10));
            slot.bindStream(recordingStream());

            await harness.session.closeOpenStreamBeforeControl();
            await log().flush();

            expect(harness.pooledConnection.state).toBe(PooledConnectionState.Dead);
            expect(capturedLogs.records().some(
                (record) => record.message.includes("Closing the transaction's open stream")
            )).toBe(true);
        });

        test("a boundary with no stream open closes nothing and warns about nothing", async () => {
            const capturedLogs = captureLogs();
            const harness = buildSessionHarness();

            await harness.session.closeOpenStreamBeforeControl();
            await log().flush();

            expect(capturedLogs.records().some((record) => record.message.includes("still open when the transaction"))).toBe(false);
        });

        test("a stream's own work bypasses the stream-open refusal — the slot IS its claim on the queue", async () => {
            const harness = buildSessionHarness();

            harness.session.claimStreamSlot(streamDescription());

            expect(await harness.session.enqueueStreamWork(async () => "read", { allowAborted: false })).toBe("read");
        });

        test("a settled session refuses a stream's work outright, whatever it is allowed to tolerate", async () => {
            // Settlement surrenders the slot and warns as it goes; the
            // warning is the case above's subject, not this one's.
            captureLogs();

            const harness = buildSessionHarness();

            harness.session.claimStreamSlot(streamDescription());
            await harness.session.settleWith(null, "rolled back");

            expect(expectSettledRefusal(() => harness.session.enqueueStreamWork(async () => "read", { allowAborted: true })).work)
                .toBe("handle use");
        });

        test("an aborted session refuses a read but ALLOWS a close — a cursor on an aborted transaction is what still needs closing", async () => {
            const harness = buildSessionHarness();

            harness.fakeConnection.scriptFailureFor("boom", queryFailure("boom"));

            await expect(harness.session.executeStatement(statement("boom"), guardedContext()))
                .rejects.toBeInstanceOf(QueryExecutionError);

            expect(() => harness.session.enqueueStreamWork(async () => "read", { allowAborted: false }))
                .toThrow(TransactionAbortedError);
            expect(await harness.session.enqueueStreamWork(async () => "closed", { allowAborted: true })).toBe("closed");
        });

        test("a connection-class abort refuses even the close — there is no session left to send it to", async () => {
            const harness = buildSessionHarness();

            harness.fakeConnection.simulateDeath();

            await expect(harness.session.executeStatement(statement("anything"), guardedContext()))
                .rejects.toBeInstanceOf(ConnectionLostError);

            expect(() => harness.session.enqueueStreamWork(async () => "closed", { allowAborted: true }))
                .toThrow(TransactionAbortedError);
        });
    });

    describe("savepoint scopes at the session's door", () => {
        test("while a scope is open, a statement from outside it is refused before anything is queued — naming the open savepoint", () => {
            // Regression: a sibling's statement under Promise.all once
            // ran inside another branch's open savepoint, and that
            // scope's rollback undid it while its caller saw success.
            const harness = buildSessionHarness();
            const scope = harness.session.openSavepointScope();

            const refusal = expectScopeConflict(() => harness.session.executeStatement(statement("sibling insert"), guardedContext()));

            expect(refusal.conflict).toBe(SavepointScopeConflict.OutsideOpenScope);
            expect(refusal.message).toContain("A statement was issued on connection 'session-unit' from outside the open savepoint scope (savepoint 'voltis_savepoint_1')");
            expect(harness.executedTexts()).toEqual([]);
            expect(scope.state).toBe("open");
        });

        test("work from inside the innermost scope passes, at any depth of its async graph", async () => {
            const harness = buildSessionHarness();
            const scope = harness.session.openSavepointScope();

            await SavepointScopeContext.run(harness.session, scope, async () =>
            {
                await new Promise((resolve) => setTimeout(resolve, 1));
                await harness.session.executeStatement(statement("scope insert"), guardedContext());
            });

            expect(harness.executedTexts()).toEqual(["scope insert"]);
        });

        test("the scope's own SAVEPOINT and RELEASE pass from the code around it — the runner issues them there", async () => {
            const harness = buildSessionHarness();

            harness.session.openSavepointScope();
            await harness.session.executeStatement(statement("savepoint control"), guardedContext({ guard: "scope-control" }));

            expect(harness.executedTexts()).toEqual(["savepoint control"]);
        });

        test("an outer scope's own work is outside the scope opened inside it — the parent must await its child", () => {
            const harness = buildSessionHarness();
            const outerScope = harness.session.openSavepointScope();

            SavepointScopeContext.run(harness.session, outerScope, () => harness.session.openSavepointScope());

            const refusal = expectScopeConflict(() =>
                SavepointScopeContext.run(harness.session, outerScope, () =>
                    harness.session.executeStatement(statement("parent insert"), guardedContext())
                )
            );

            expect(refusal.conflict).toBe(SavepointScopeConflict.OutsideOpenScope);
            expect(refusal.message).toContain("savepoint 'voltis_savepoint_2'");
        });

        test("a stream's first pull from outside the open scope is refused, and the slot stays free", () => {
            const harness = buildSessionHarness();

            harness.session.openSavepointScope();

            const refusal = expectScopeConflict(() => harness.session.claimStreamSlot(streamDescription()));

            expect(refusal.message).toContain("A stream was opened on connection 'session-unit' from outside the open savepoint scope");
            expect(harness.session.hasOpenStream).toBe(false);
        });

        test("a second scope opened beside an open one is refused, and claims no savepoint name", () => {
            const harness = buildSessionHarness();
            const firstScope = harness.session.openSavepointScope();

            const refusal = expectScopeConflict(() => harness.session.openSavepointScope());

            expect(refusal.message).toContain("A savepoint scope was entered on connection 'session-unit' from outside the open savepoint scope (savepoint 'voltis_savepoint_1')");

            harness.session.closeSavepointScope(firstScope, "released");

            expect(harness.session.openSavepointScope().savepointName).toBe("voltis_savepoint_2");
        });

        test("work started inside a scope that rolled back is refused afterwards, so nothing a failed scope started outlives it", () => {
            const harness = buildSessionHarness();
            const scope = harness.session.openSavepointScope();

            harness.session.closeSavepointScope(scope, "rolled back");

            const refusal = expectScopeConflict(() =>
                SavepointScopeContext.run(harness.session, scope, () =>
                    harness.session.executeStatement(statement("straggler"), guardedContext())
                )
            );

            expect(refusal.conflict).toBe(SavepointScopeConflict.ScopeEnded);
            expect(refusal.message).toContain("from savepoint 'voltis_savepoint_1', which has already rolled back");
        });

        test("work started inside a scope that released carries on in the scope it returned to", async () => {
            const harness = buildSessionHarness();
            const scope = harness.session.openSavepointScope();

            harness.session.closeSavepointScope(scope, "released");

            await SavepointScopeContext.run(harness.session, scope, async () =>
            {
                await harness.session.executeStatement(statement("straggler"), guardedContext());
            });

            expect(harness.executedTexts()).toEqual(["straggler"]);
        });

        test("abandoning the scopes inside one takes them off the stack, and their remaining work is refused", () => {
            const harness = buildSessionHarness();
            const outerScope = harness.session.openSavepointScope();
            const innerScope = SavepointScopeContext.run(harness.session, outerScope, () => harness.session.openSavepointScope());

            expect(harness.session.abandonScopesInside(outerScope)).toEqual([innerScope]);
            expect(innerScope.state).toBe("abandoned");
            expect(harness.session.savepointDepth).toBe(1);

            const refusal = expectScopeConflict(() =>
                SavepointScopeContext.run(harness.session, innerScope, () =>
                    harness.session.executeStatement(statement("abandoned scope's insert"), guardedContext())
                )
            );

            expect(refusal.conflict).toBe(SavepointScopeConflict.ScopeEnded);
            expect(refusal.message).toContain("which has already been rolled back with the scope around it");

            // Its own exit later reports a rollback; the abandonment stands.
            harness.session.closeSavepointScope(innerScope, "rolled back");

            expect(innerScope.state).toBe("abandoned");
            expect(harness.session.savepointDepth).toBe(1);
        });

        test("an empty batch's entry check refuses exactly as a scope entry would", () => {
            const harness = buildSessionHarness();

            harness.session.openSavepointScope();

            expect(expectScopeConflict(() => harness.session.assertMayOpenSavepointScope()).conflict)
                .toBe(SavepointScopeConflict.OutsideOpenScope);
        });
    });

    describe("hooks and rollback listeners belong to the scope that registered them", () => {
        test("a scope's rollback runs only its own listeners — and those of scopes released into it — newest first", () => {
            const harness = buildSessionHarness();
            const runOrder: string[] = [];
            const register = (label: string): void =>
            {
                harness.session.registerRollbackListener(() =>
                {
                    runOrder.push(label);
                });
            };

            register("top level");
            const scope = harness.session.openSavepointScope();

            SavepointScopeContext.run(harness.session, scope, () =>
            {
                register("scope, first");
                const innerScope = harness.session.openSavepointScope();

                SavepointScopeContext.run(harness.session, innerScope, () => register("released inner scope"));
                harness.session.closeSavepointScope(innerScope, "released");
                register("scope, last");
            });

            expect(harness.session.runRollbackListenersRegisteredIn(scope)).toBe(3);
            expect(runOrder).toEqual(["scope, last", "released inner scope", "scope, first"]);

            // The top-level listener is the transaction's: it waits for the terminal settle.
            expect(harness.session.runAllRollbackListeners()).toBe(1);
            expect(runOrder.at(-1)).toBe("top level");
        });

        test("a registration made outside a scope while it is open is not the scope's to settle", () => {
            // Regression: attribution by position once let a sibling's
            // listener, registered for work done before the scope's
            // savepoint existed, run on the scope's rollback — an id
            // cleared while its row still stood.
            const harness = buildSessionHarness();
            const runOrder: string[] = [];
            const scope = harness.session.openSavepointScope();

            harness.session.registerRollbackListener(() =>
            {
                runOrder.push("sibling");
            });
            harness.session.queueAfterCommitHook(() => undefined);

            expect(harness.session.runRollbackListenersRegisteredIn(scope)).toBe(0);
            expect(harness.session.discardHooksRegisteredIn(scope)).toEqual({ discardedAfterCommitCount: 0, discardedAfterRollbackCount: 0 });
            expect(runOrder).toEqual([]);
            expect(harness.session.drainAfterCommitHooks()).toHaveLength(1);
        });

        test("a hook or listener registered from a scope that rolled back is refused, as its statements are; from a released scope it is accepted", () => {
            // The rollback already settled what the scope registered, so a
            // late hook would fire for undone work and a late listener
            // would never run.
            const harness = buildSessionHarness();
            const failedScope = harness.session.openSavepointScope();

            harness.session.closeSavepointScope(failedScope, "rolled back");

            const hookRefusal = expectScopeConflict(() =>
                SavepointScopeContext.run(harness.session, failedScope, () => harness.session.queueAfterCommitHook(() => undefined))
            );
            const listenerRefusal = expectScopeConflict(() =>
                SavepointScopeContext.run(harness.session, failedScope, () => harness.session.registerRollbackListener(() => undefined))
            );

            expect(hookRefusal.message).toContain("A hook was registered on connection 'session-unit' from savepoint 'voltis_savepoint_1', which has already rolled back");
            expect(listenerRefusal.message).toContain("A rollback listener was registered on connection 'session-unit'");
            expect(harness.session.drainAfterCommitHooks()).toEqual([]);

            const releasedScope = harness.session.openSavepointScope();

            harness.session.closeSavepointScope(releasedScope, "released");
            SavepointScopeContext.run(harness.session, releasedScope, () => harness.session.queueAfterCommitHook(() => undefined));

            expect(harness.session.drainAfterCommitHooks()).toHaveLength(1);
        });

        test("a queue push placed behind the COMMIT from a scope that rolled back is refused as a queued job, not a hook its caller never wrote", () => {
            const harness = buildSessionHarness();
            const failedScope = harness.session.openSavepointScope();

            harness.session.closeSavepointScope(failedScope, "rolled back");

            const pushRefusal = expectScopeConflict(() =>
                SavepointScopeContext.run(harness.session, failedScope, () => harness.session.queuePushAfterCommit(() => undefined))
            );

            expect(pushRefusal.message).toContain(
                "A job, or a delivery to a queued listener, was queued inside the transaction on connection 'session-unit' " +
                "from savepoint 'voltis_savepoint_1', which has already rolled back."
            );
            expect(pushRefusal.message).not.toContain("hook");
            expect(harness.session.drainAfterCommitHooks()).toEqual([]);
        });

        test("a queue push placed behind the COMMIT is queued and discarded as a hook is: it rides the COMMIT, and a scope's rollback drops it", () => {
            const harness = buildSessionHarness();
            const keptPush = (): void => undefined;
            const scope = harness.session.openSavepointScope();

            harness.session.queuePushAfterCommit(keptPush);
            SavepointScopeContext.run(harness.session, scope, () => harness.session.queuePushAfterCommit(() => undefined));

            expect(harness.session.discardHooksRegisteredIn(scope)).toEqual({ discardedAfterCommitCount: 1, discardedAfterRollbackCount: 0 });
            expect(harness.session.drainAfterCommitHooks()).toEqual([keptPush]);
        });

        test("a scope's rollback discards the hooks registered in it and keeps the rest, in registration order", () => {
            const harness = buildSessionHarness();
            const keptBefore = (): void => undefined;
            const keptAfter = (): void => undefined;
            const scope = harness.session.openSavepointScope();

            harness.session.queueAfterCommitHook(keptBefore);
            SavepointScopeContext.run(harness.session, scope, () =>
            {
                harness.session.queueAfterCommitHook(() => undefined);
                harness.session.queueAfterRollbackHook(() => undefined);
            });
            harness.session.queueAfterCommitHook(keptAfter);

            expect(harness.session.discardHooksRegisteredIn(scope)).toEqual({ discardedAfterCommitCount: 1, discardedAfterRollbackCount: 1 });
            expect(harness.session.drainAfterCommitHooks()).toEqual([keptBefore, keptAfter]);
            expect(harness.session.drainAfterRollbackHooks()).toEqual([]);
        });
    });

    describe("commit listeners settle state built across the whole transaction", () => {
        test("run in registration order once the COMMIT is sent, told whether it was acknowledged or lost, and run at most once", () => {
            const harness = buildSessionHarness();
            const runs: string[] = [];

            harness.session.registerCommitListener((outcome) =>
            {
                runs.push(`first: ${outcome}`);

                return undefined;
            });
            harness.session.registerCommitListener((outcome) =>
            {
                runs.push(`second: ${outcome}`);

                return undefined;
            });

            expect(harness.session.runCommitListeners("committed")).toBe(2);
            expect(harness.session.runCommitListeners("committed")).toBe(0);
            expect(runs).toEqual(["first: committed", "second: committed"]);

            harness.session.registerCommitListener((outcome) =>
            {
                runs.push(`third: ${outcome}`);

                return undefined;
            });

            expect(harness.session.runCommitListeners("commit-lost")).toBe(1);
            expect(runs.at(-1)).toBe("third: commit-lost");
        });

        test("are transaction-level: a savepoint scope's rollback leaves them in place, the transaction's own rollback drops them unrun", () => {
            const harness = buildSessionHarness();
            const runs: string[] = [];
            const scope = harness.session.openSavepointScope();

            SavepointScopeContext.run(harness.session, scope, () =>
            {
                harness.session.registerCommitListener(() =>
                {
                    runs.push("registered inside the scope");

                    return undefined;
                });
            });

            expect(harness.session.runRollbackListenersRegisteredIn(scope)).toBe(0);
            harness.session.closeSavepointScope(scope, "rolled back");

            expect(harness.session.runCommitListeners("committed")).toBe(1);
            expect(runs).toEqual(["registered inside the scope"]);

            harness.session.registerCommitListener(() =>
            {
                runs.push("never: the transaction rolled back");

                return undefined;
            });
            harness.session.runAllRollbackListeners();

            expect(harness.session.runCommitListeners("committed")).toBe(0);
            expect(runs).toEqual(["registered inside the scope"]);
        });

        test("a listener that throws is logged at ERROR naming the connection and outcome, and the rest still run", async () => {
            const transport = captureLogs();
            const harness = buildSessionHarness();
            const runs: string[] = [];

            harness.session.registerCommitListener(() =>
            {
                throw new Error("the listener's own failure");
            });
            harness.session.registerCommitListener(() =>
            {
                runs.push("after the failing one");

                return undefined;
            });

            expect(harness.session.runCommitListeners("committed")).toBe(2);
            expect(runs).toEqual(["after the failing one"]);

            await log().flush();

            const failures = transport.records().filter((record) => record.level === LogLevel.ERROR);

            expect(failures).toHaveLength(1);
            expect(failures[0]?.message).toContain("A commit listener on 'session-unit' failed while settling in-memory state for the transaction's COMMIT");
            expect(failures[0]?.context).toEqual({ connection: "session-unit", outcome: "committed", error: "the listener's own failure" });
        });

        test("registration is refused once settlement has begun, when nothing would ever run it", async () => {
            const harness = buildSessionHarness();

            await harness.session.settleWith(statement("commit"), "committed");

            let refusal: unknown = null;

            try
            {
                harness.session.registerCommitListener(() => undefined);
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(TransactionSettledError);
            expect((refusal as TransactionSettledError).work).toBe("handle use");
        });
    });

    describe("the transaction's own rollback listeners undo state built across the whole transaction", () => {
        test("run when the transaction rolls back, after every listener a scope of its work registered, newest first among their own, and are counted with them", () => {
            const harness = buildSessionHarness();
            const runOrder: string[] = [];
            const scope = harness.session.openSavepointScope();

            harness.session.registerTransactionRollbackListener(() =>
            {
                runOrder.push("transaction's own, first");
            });
            harness.session.registerRollbackListener(() =>
            {
                runOrder.push("top level");
            });
            SavepointScopeContext.run(harness.session, scope, () =>
            {
                harness.session.registerRollbackListener(() =>
                {
                    runOrder.push("scope");
                });
                harness.session.registerTransactionRollbackListener(() =>
                {
                    runOrder.push("transaction's own, from the scope");
                });
            });
            harness.session.closeSavepointScope(scope, "released");
            harness.session.registerTransactionRollbackListener(() =>
            {
                runOrder.push("transaction's own, last");
            });

            expect(harness.session.runAllRollbackListeners()).toBe(5);
            expect(runOrder).toEqual([
                "scope",
                "top level",
                "transaction's own, last",
                "transaction's own, from the scope",
                "transaction's own, first",
            ]);
            expect(harness.session.runAllRollbackListeners()).toBe(0);
        });

        test("are transaction-level: a savepoint scope's rollback leaves them in place, one registered from inside the scope included, and the transaction's rollback runs them", () => {
            const harness = buildSessionHarness();
            const runs: string[] = [];
            const scope = harness.session.openSavepointScope();

            SavepointScopeContext.run(harness.session, scope, () =>
            {
                harness.session.registerTransactionRollbackListener(() =>
                {
                    runs.push("registered inside the scope");
                });
            });

            expect(harness.session.runRollbackListenersRegisteredIn(scope)).toBe(0);
            harness.session.closeSavepointScope(scope, "rolled back");
            expect(runs).toEqual([]);

            expect(harness.session.runAllRollbackListeners()).toBe(1);
            expect(runs).toEqual(["registered inside the scope"]);
        });

        test("are accepted from work a scope that has already rolled back left running: no scope owns them, and the transaction's rollback is still to come", () => {
            const harness = buildSessionHarness();
            const runs: string[] = [];
            const failedScope = harness.session.openSavepointScope();

            harness.session.closeSavepointScope(failedScope, "rolled back");
            SavepointScopeContext.run(harness.session, failedScope, () =>
            {
                harness.session.registerTransactionRollbackListener(() =>
                {
                    runs.push("from the failed scope's work");
                });
            });

            expect(harness.session.runAllRollbackListeners()).toBe(1);
            expect(runs).toEqual(["from the failed scope's work"]);
        });

        test("are dropped unrun with the journal when the work may stand, and counted with it, so a later rollback runs none", () => {
            const harness = buildSessionHarness();
            const runs: string[] = [];

            harness.session.registerRollbackListener(() =>
            {
                runs.push("scoped");
            });
            harness.session.registerTransactionRollbackListener(() =>
            {
                runs.push("transaction's own");
            });
            harness.session.registerTransactionRollbackListener(() =>
            {
                runs.push("transaction's own, second");
            });

            expect(harness.session.dropRollbackListeners()).toBe(3);
            expect(harness.session.runAllRollbackListeners()).toBe(0);
            expect(runs).toEqual([]);
        });

        test("a listener that throws is logged at ERROR naming the connection, and the rest still run", async () => {
            const transport = captureLogs();
            const harness = buildSessionHarness();
            const runs: string[] = [];

            harness.session.registerTransactionRollbackListener(() =>
            {
                runs.push("registered first, so run last");
            });
            harness.session.registerTransactionRollbackListener(() =>
            {
                throw new Error("the listener's own failure");
            });

            expect(harness.session.runAllRollbackListeners()).toBe(2);
            expect(runs).toEqual(["registered first, so run last"]);

            await log().flush();

            const failures = transport.records().filter((record) => record.level === LogLevel.ERROR);

            expect(failures).toHaveLength(1);
            expect(failures[0]?.message).toContain("A rollback listener on 'session-unit' failed while undoing in-memory state for the transaction");
            expect(failures[0]?.context).toEqual({ connection: "session-unit", rolledBackScope: "the transaction", error: "the listener's own failure" });
        });

        test("registration is refused once settlement has begun, when nothing would ever run it", async () => {
            const harness = buildSessionHarness();

            await harness.session.settleWith(statement("rollback"), "rolled back");

            const refusal = expectSettledRefusal(() => harness.session.registerTransactionRollbackListener(() => undefined));

            expect([refusal.work, refusal.settledOutcome, refusal.connectionName]).toEqual(["handle use", "rolled back", "session-unit"]);
            expect(harness.session.runAllRollbackListeners()).toBe(0);
        });
    });

    describe("COMMIT on a connection that is already gone", () => {
        test("a connection the driver declared dead never receives the COMMIT — the transaction rolled back with its session", async () => {
            // Regression: the COMMIT was once sent anyway, failed as a
            // lost connection, and was reported as an UNKNOWN outcome
            // although nothing could have committed.
            const harness = buildSessionHarness();

            harness.fakeConnection.simulateDeath();

            await expect(harness.session.settleWith(statement("commit"), "committed", statement("rollback")))
                .rejects.toBeInstanceOf(ConnectionLostError);

            expect(harness.executedTexts()).toEqual([]);
            expect(harness.session.settledOutcome).toBe("rolled back");
            expect(harness.session.wasTerminalStatementSent).toBe(false);
        });

        test("a connection closed under the transaction never receives the COMMIT either", async () => {
            const harness = buildSessionHarness();

            harness.pooledConnection.markRetiring();
            harness.pooledConnection.markClosed();

            const commitFailure = await harness.session.settleWith(statement("commit"), "committed", statement("rollback"))
                .then(() => null, (thrown: unknown) => thrown);

            expect(commitFailure).toBeInstanceOf(ConnectionLostError);
            expect((commitFailure as ConnectionLostError).message).toContain("before COMMIT could be sent");
            expect(harness.executedTexts()).toEqual([]);
            expect(harness.session.wasTerminalStatementSent).toBe(false);
        });

        test("a connection only MARKED dead for eviction still receives its COMMIT — a cursor-close failure does not cost the commit", async () => {
            // The eviction mark says the session is in doubt, not gone:
            // the socket may still work, and the work deserves its COMMIT.
            captureLogs();

            const harness = buildSessionHarness();

            harness.fakeConnection.scriptCursorCloseFailure(new Error("the portal close failed"));

            const slot = harness.session.claimStreamSlot(streamDescription());

            slot.bindCursor(await harness.fakeConnection.openCursor(statement("select id from users"), 10));
            slot.bindStream(recordingStream());

            await harness.session.settleWith(statement("commit"), "committed", statement("rollback"));

            expect(harness.pooledConnection.state).toBe(PooledConnectionState.Dead);
            expect(harness.executedTexts()).toEqual(["commit"]);
            expect(harness.session.settledOutcome).toBe("committed");
            expect(harness.session.wasTerminalStatementSent).toBe(true);
        });

        test("a COMMIT that went to the driver and failed is marked sent — that is the one ambiguous outcome", async () => {
            const harness = buildSessionHarness();

            harness.fakeConnection.scriptFailureFor("commit", new ConnectionLostError("postgres://fake:***@fake-host:5432/fake_database", "acknowledgement lost"));

            await expect(harness.session.settleWith(statement("commit"), "committed", statement("rollback")))
                .rejects.toBeInstanceOf(ConnectionLostError);

            expect(harness.executedTexts()).toEqual(["commit"]);
            expect(harness.session.wasTerminalStatementSent).toBe(true);
        });
    });
});
