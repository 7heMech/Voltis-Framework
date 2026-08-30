import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";
import { ManualDatabaseTransaction } from "@voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionOptionsInvalidError } from "@voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import type { ManualTransactionOptions, TransactionOptions } from "@voltis/modules/Database/Types/TransactionOptions";
import type { PooledConnection } from "@voltis/modules/Database/Pool/PooledConnection";
import type { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
import type { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import type { TransactionBeginModes } from "@voltis/modules/Database/Types/TransactionBeginModes";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { TransactionStatementContext } from "@voltis/modules/Database/Types/TransactionStatementContext";

type TransactionRunnerDependencies = {
    readonly connectionName: string;
    readonly writePool: ConnectionPool;
    readonly readPool: ConnectionPool | null;
    readonly router: ReadWriteRouter;
    readonly dialect: SqlDialect;
    readonly rawCompiler: RawSqlCompiler;
    readonly taggedCompiler: TaggedSqlCompiler;
    readonly container: ServiceContainer;
    readonly defaultRetries: number;
    readonly configuredIdleInTransactionTimeoutMs: number | null;
    readonly defaultAfterCommitHookFailureMode: AfterCommitHookFailureMode;
    readonly slowQueryThresholdMs: number | null;
    readonly slowTransactionThresholdMs: number | null;

    /** Test seam for the retry backoff wait — production uses a real timer. */
    readonly sleepFn?: (delayMs: number) => Promise<void>;
};

/** How one attempt sits inside its retry run — threaded through the settle paths. */
type AttemptContext = {
    readonly attemptNumber: number;
    readonly willRetryOnClass40: boolean;
    readonly retryCount: number;
};

/**
 * THE transaction choke point for one connection entry: every
 * `BEGIN` / `SAVEPOINT` / `COMMIT` / `ROLLBACK` the module ever sends
 * is composed (via the dialect) and driven from this class — the
 * structural seam future lifecycle events attach to without refactor.
 *
 * It owns: option validation (loud, before any socket); nested-call
 * detection through `TransactionScope` (same connection → savepoint
 * scope on the existing session, after the compatibility checks);
 * side resolution through the EXISTING router (sticky flags at BEGIN
 * for free); the class-40 retry loop with full-jitter backoff; the
 * settle rules that guarantee a connection never returns to the pool
 * possibly-in-transaction; hook orchestration after release; and the
 * manual escape hatch with its leak-net registration.
 */
export class TransactionRunner
{
    /** Full-jitter backoff base: attempt N waits `random(0, min(cap, base × 2^(N−1)))` ms. */
    public static readonly RETRY_BASE_DELAY_MS: number = 50;

    /** The backoff ceiling — contention should re-run soon, not queue for seconds. */
    public static readonly RETRY_MAX_DELAY_MS: number = 1_000;

    private readonly connectionName: string;
    private readonly writePool: ConnectionPool;
    private readonly readPool: ConnectionPool | null;
    private readonly router: ReadWriteRouter;
    private readonly dialect: SqlDialect;
    private readonly rawCompiler: RawSqlCompiler;
    private readonly taggedCompiler: TaggedSqlCompiler;
    private readonly container: ServiceContainer;
    private readonly defaultRetries: number;
    private readonly configuredIdleInTransactionTimeoutMs: number | null;
    private readonly defaultAfterCommitHookFailureMode: AfterCommitHookFailureMode;
    private readonly slowQueryThresholdMs: number | null;
    private readonly slowTransactionThresholdMs: number | null;
    private readonly sleepFn: (delayMs: number) => Promise<void>;

    public constructor(dependencies: TransactionRunnerDependencies)
    {
        this.connectionName = dependencies.connectionName;
        this.writePool = dependencies.writePool;
        this.readPool = dependencies.readPool;
        this.router = dependencies.router;
        this.dialect = dependencies.dialect;
        this.rawCompiler = dependencies.rawCompiler;
        this.taggedCompiler = dependencies.taggedCompiler;
        this.container = dependencies.container;
        this.defaultRetries = dependencies.defaultRetries;
        this.configuredIdleInTransactionTimeoutMs = dependencies.configuredIdleInTransactionTimeoutMs;
        this.defaultAfterCommitHookFailureMode = dependencies.defaultAfterCommitHookFailureMode;
        this.slowQueryThresholdMs = dependencies.slowQueryThresholdMs;
        this.slowTransactionThresholdMs = dependencies.slowTransactionThresholdMs;
        this.sleepFn = dependencies.sleepFn
            ?? ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
    }

    /**
     * The callback API. A call while a transaction is already active
     * on this connection (ambiently) becomes a savepoint scope on the
     * existing session — the callback receives the SAME handle — after
     * the nested-option compatibility checks. Otherwise: validate,
     * resolve, and run the top-level attempt loop.
     */
    public async runCallbackTransaction<ReturnType>(
        callback: (transaction: DatabaseTransaction) => Promise<ReturnType>,
        options: TransactionOptions | undefined,
        pinnedSide: ConnectionSide | null
    ): Promise<ReturnType>
    {
        const activeSession = TransactionScope.activeSessionFor(this.connectionName);

        if (activeSession !== null)
        {
            this.validateNestedScopeOptions(options, activeSession);

            return await this.runSavepointScope(activeSession, async () => await callback(activeSession.handle));
        }

        this.validateTopLevelOptions(options, pinnedSide, { allowsRetries: true });

        const resolvedRetries = options?.retries ?? this.defaultRetries;
        const beginModes = this.resolveBeginModes(options);
        const hookFailureMode = options?.afterCommitHookFailure ?? this.defaultAfterCommitHookFailureMode;
        const maximumAttempts = resolvedRetries + 1;
        const runStartedAtMs = performance.now();
        let lastRetryableFailure: DeadlockDetectedError | SerializationFailureError | null = null;

        for (let attemptNumber = 1; ; attemptNumber += 1)
        {
            const attemptContext: AttemptContext = {
                attemptNumber,
                willRetryOnClass40: attemptNumber < maximumAttempts,
                retryCount: attemptNumber - 1,
            };

            try
            {
                return await this.runSingleCallbackAttempt(
                    callback, 
                    beginModes, 
                    hookFailureMode, 
                    pinnedSide, 
                    attemptContext
                );
            }
            catch (attemptFailure)
            {
                if (TransactionRunner.isRetryableFailure(attemptFailure) === false)
                {
                    this.warnIfRetryAbandoned(attemptContext, attemptFailure, lastRetryableFailure);
                    throw attemptFailure;
                }

                lastRetryableFailure = attemptFailure;

                if (attemptNumber >= maximumAttempts)
                {
                    this.warnRetryExhaustionIfRetriesWereOn(resolvedRetries, attemptNumber, runStartedAtMs);
                    throw attemptFailure;
                }

                const backoffDelayMs = this.computeBackoffDelayMs(attemptNumber);

                log().channel("Database").debug(
                    `Transaction on '${this.connectionName}' hit ${attemptFailure.name} on attempt ` +
                    `${attemptNumber} of ${maximumAttempts} — retrying in ${backoffDelayMs}ms.`,
                    {
                        connection: this.connectionName,
                        error: attemptFailure.name,
                        attempt: attemptNumber,
                        maximumAttempts,
                        backoffDelayMs,
                    }
                );

                await this.sleepFn(backoffDelayMs);
            }
        }
    }

    /**
     * The manual escape hatch. Refused while an ambient transaction is
     * active on this connection — the callback API owns composition,
     * and a savepoint-scoped handle whose `commit()` meant "release a
     * savepoint" would give the verb two meanings. Inside a live
     * request scope the handle is registered with the invocation's
     * leak net; frameless work has no settlement moment to hook, and
     * the deep net is the server's own idle-in-transaction timeout.
     */
    public async beginManualTransaction(
        options: ManualTransactionOptions | undefined,
        pinnedSide: ConnectionSide | null
    ): Promise<ManualDatabaseTransaction>
    {
        if (TransactionScope.activeSessionFor(this.connectionName) !== null)
        {
            throw new TransactionOptionsInvalidError(
                `beginTransaction() was called while a transaction is already active on '${this.connectionName}' ` +
                `in this async context. The callback API owns composition: a nested db().transaction(...) joins ` +
                `the active transaction as a savepoint scope, and a deliberate partial-failure boundary is ` +
                `trx.savepoint(...). The manual escape hatch never nests.`
            );
        }

        this.validateTopLevelOptions(options, pinnedSide, { allowsRetries: false });

        const beginModes = this.resolveBeginModes(options);
        const hookFailureMode = options?.afterCommitHookFailure ?? this.defaultAfterCommitHookFailureMode;
        const side = await this.router.resolveSideForOperation(
            beginModes.readOnly ? ConnectionSide.Read : ConnectionSide.Write,
            pinnedSide
        );
        const pool = this.poolForSide(side);
        const pooledConnection = await pool.acquire();
        const session = new TransactionSession({
            connectionName: this.connectionName,
            pool,
            pooledConnection,
            side,
            beginModes,
            afterCommitHookFailureMode: hookFailureMode,
            slowQueryThresholdMs: this.slowQueryThresholdMs,
        });
        const handle = new ManualDatabaseTransaction({
            session,
            runner: this,
            rawCompiler: this.rawCompiler,
            taggedCompiler: this.taggedCompiler,
        });

        session.bindHandle(handle);
        await this.runBeginRecipeOrEvict(session, pool, pooledConnection, beginModes);
        this.logBegin(session, { attemptNumber: 1, manual: true });
        await this.registerWithLeakNetWhenFramed(handle, session);

        return handle;
    }

    /**
     * One savepoint scope on an active session — both entry points
     * (`trx.savepoint(...)` and a composed nested `transaction()`)
     * land here. Entry and exit statements run through the session's
     * serialised queue like every other statement; on failure the
     * scope recovers via `ROLLBACK TO SAVEPOINT` — Postgres's own
     * recovery — unless the transaction is doomed beyond it
     * (connection loss, or a class-40 failure, which taints the whole
     * transaction and must reach the outermost caller for retry).
     */
    public async runSavepointScope<ReturnType>(
        session: TransactionSession,
        work: () => Promise<ReturnType>
    ): Promise<ReturnType>
    {
        session.assertUsableForNewWork();

        const savepointName = session.claimNextSavepointName();
        const scopeDepth = session.enterSavepointScope();

        try
        {
            const savepointStatement = this.dialect.composeSavepointStatement(savepointName);

            await session.executeStatement(
                savepointStatement,
                TransactionRunner.controlStatementContext(savepointStatement, "guarded")
            );

            log().channel("Database").debug(
                `Savepoint '${savepointName}' entered on '${this.connectionName}' (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );

            let workValue: ReturnType;

            try
            {
                workValue = await work();
            }
            catch (workError)
            {
                await this.recoverScopeAfterFailure(session, savepointName, scopeDepth);
                throw workError;
            }

            if (session.isAborted)
            {
                // The work swallowed its own statement failure inside the
                // scope: its state is rolled back with the savepoint, so
                // returning its value would be a lie — the scope exits
                // aborted, loudly, with the original failure as cause.
                const abortedCause = session.abortedCause;

                await this.recoverScopeAfterFailure(session, savepointName, scopeDepth);
                throw new TransactionAbortedError(this.connectionName, { cause: abortedCause });
            }

            const releaseStatement = this.dialect.composeReleaseSavepointStatement(savepointName);

            await session.executeStatement(
                releaseStatement,
                TransactionRunner.controlStatementContext(releaseStatement, "guarded")
            );

            log().channel("Database").debug(
                `Savepoint '${savepointName}' released on '${this.connectionName}' (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );

            return workValue;
        }
        finally
        {
            session.exitSavepointScope();
        }
    }

    /**
     * Settle a manual handle — exactly once; the session's own guard
     * refuses the second settle. `commit()` on an aborted transaction
     * is refused with the honest error (the server would roll it back
     * anyway); `rollback()` is always valid, and on a lost connection
     * the terminal statement is skipped — there is no session to send
     * it to, and the corpse is already marked for eviction.
     */
    public async settleManualTransaction(session: TransactionSession, verb: "commit" | "rollback"): Promise<void>
    {
        const attemptContext: AttemptContext = { attemptNumber: 1, willRetryOnClass40: false, retryCount: 0 };

        if (verb === "commit")
        {
            if (session.isAborted)
            {
                throw new TransactionAbortedError(session.connectionName, { cause: session.abortedCause });
            }

            await this.settleAsCommitted(session, attemptContext);

            return;
        }

        const skipTerminalStatement = session.hasConnectionClassAbort
            || session.pooledConnection.state === PooledConnectionState.Dead;

        try
        {
            await session.settleWith(
                skipTerminalStatement ? null : this.dialect.composeRollbackStatement(),
                "rolled back"
            );
        }
        catch (rollbackFailure)
        {
            // The exactly-once guard's refusal is a caller error, not a
            // wire failure: no ROLLBACK was sent and nothing is held, so
            // the eviction warning below would be a lie.
            if (rollbackFailure instanceof TransactionSettledError)
            {
                throw rollbackFailure;
            }

            await session.pool.release(session.pooledConnection);
            log().channel("Database").warn(
                `ROLLBACK on '${session.connectionName}' failed — the connection is evicted rather than ` +
                `returned possibly-in-transaction.`,
                {
                    connection: session.connectionName,
                    error: rollbackFailure instanceof Error ? rollbackFailure.message : String(rollbackFailure),
                }
            );
            throw rollbackFailure;
        }

        await session.pool.release(session.pooledConnection);
        this.logSettled(session, "rolled back", attemptContext);
        await this.runAfterRollbackHooks(session.drainAfterRollbackHooks(), session.connectionName);
    }

    private async runSingleCallbackAttempt<ReturnType>(
        callback: (transaction: DatabaseTransaction) => Promise<ReturnType>,
        beginModes: TransactionBeginModes,
        hookFailureMode: AfterCommitHookFailureMode,
        pinnedSide: ConnectionSide | null,
        attemptContext: AttemptContext
    ): Promise<ReturnType>
    {
        // Side resolution through the EXISTING router: a write-natured
        // BEGIN flags sticky for the invocation exactly like any write.
        const side = await this.router.resolveSideForOperation(
            beginModes.readOnly ? ConnectionSide.Read : ConnectionSide.Write,
            pinnedSide
        );
        const pool = this.poolForSide(side);
        const pooledConnection = await pool.acquire();
        const session = new TransactionSession({
            connectionName: this.connectionName,
            pool,
            pooledConnection,
            side,
            beginModes,
            afterCommitHookFailureMode: hookFailureMode,
            slowQueryThresholdMs: this.slowQueryThresholdMs,
        });
        const handle = new DatabaseTransaction({
            session,
            runner: this,
            rawCompiler: this.rawCompiler,
            taggedCompiler: this.taggedCompiler,
        });

        session.bindHandle(handle);
        await this.runBeginRecipeOrEvict(session, pool, pooledConnection, beginModes);
        this.logBegin(session, { attemptNumber: attemptContext.attemptNumber, manual: false });

        let callbackValue: ReturnType;

        try
        {
            callbackValue = await TransactionScope.runWithSession(
                this.connectionName,
                session,
                async () => await callback(handle)
            );
        }
        catch (callbackError)
        {
            await this.settleAsRolledBack(session, callbackError, attemptContext);
            throw callbackError;
        }

        await this.settleAsCommitted(session, attemptContext);

        return callbackValue;
    }

    /**
     * The rollback settle: send `ROLLBACK` unless the connection is
     * already gone (no session to send it to; the corpse is marked and
     * the release path evicts it). A ROLLBACK failure is logged and
     * NEVER masks the callback's own error. Hooks run after release —
     * discarded entirely when this attempt's class-40 failure is about
     * to be retried, because only the surviving attempt's hooks may
     * run.
     */
    private async settleAsRolledBack(
        session: TransactionSession,
        callbackError: unknown,
        attemptContext: AttemptContext
    ): Promise<void>
    {
        const skipTerminalStatement = session.hasConnectionClassAbort
            || session.pooledConnection.state === PooledConnectionState.Dead
            || callbackError instanceof ConnectionLostError;

        try
        {
            await session.settleWith(
                skipTerminalStatement ? null : this.dialect.composeRollbackStatement(),
                "rolled back"
            );
        }
        catch (rollbackFailure)
        {
            log().channel("Database").warn(
                `ROLLBACK on '${session.connectionName}' failed after the callback's error — the connection ` +
                `is evicted; the original error still propagates.`,
                {
                    connection: session.connectionName,
                    error: rollbackFailure instanceof Error ? rollbackFailure.message : String(rollbackFailure),
                }
            );
        }

        await session.pool.release(session.pooledConnection);

        const discardHooksForRetry = attemptContext.willRetryOnClass40
            && TransactionRunner.isRetryableFailure(callbackError);

        if (discardHooksForRetry === false)
        {
            await this.runAfterRollbackHooks(session.drainAfterRollbackHooks(), session.connectionName);
        }

        this.logSettled(session, "rolled back", attemptContext);
    }

    /**
     * The commit settle. Three failure shapes, each with its own
     * honest handling: a class-40 COMMIT failure (SSI reports at
     * commit time) is a clean server-side rollback and retries like
     * any other; a connection-class COMMIT failure is the one
     * genuinely AMBIGUOUS outcome — never retried, neither hook queue
     * runs, and the warning says so; any other COMMIT failure is a
     * server-side rollback, so the rollback hooks run. Every failed
     * terminal statement has already marked the connection dead.
     */
    private async settleAsCommitted(session: TransactionSession, attemptContext: AttemptContext): Promise<void>
    {
        try
        {
            await session.settleWith(this.dialect.composeCommitStatement(), "committed");
        }
        catch (commitFailure)
        {
            // The exactly-once guard's refusal is a caller error, not a
            // wire failure: the session settled earlier, its connection
            // already went back to the pool, and no COMMIT was sent —
            // so none of the wire-failure handling below may run.
            if (commitFailure instanceof TransactionSettledError)
            {
                throw commitFailure;
            }

            await session.pool.release(session.pooledConnection);

            if (commitFailure instanceof ConnectionLostError)
            {
                log().channel("Database").warn(
                    `COMMIT on '${session.connectionName}' was interrupted by connection loss — the outcome is ` +
                    `UNKNOWN: the server may or may not have made the transaction durable; the acknowledgement ` +
                    `is what was lost. Neither afterCommit nor afterRollback hooks run.`,
                    {
                        connection: session.connectionName,
                        statementCount: session.statementTotal,
                        durationMs: Math.round(performance.now() - session.startedAtMonotonicMs),
                    }
                );
                
                throw commitFailure;
            }

            const discardHooksForRetry = attemptContext.willRetryOnClass40
                && TransactionRunner.isRetryableFailure(commitFailure);

            if (discardHooksForRetry === false)
            {
                await this.runAfterRollbackHooks(session.drainAfterRollbackHooks(), session.connectionName);
            }

            this.logSettled(session, "rolled back", attemptContext);
            throw commitFailure;
        }

        await session.pool.release(session.pooledConnection);
        this.logSettled(session, "committed", attemptContext);
        await this.runAfterCommitHooks(
            session.drainAfterCommitHooks(),
            session.afterCommitHookFailureMode,
            session.connectionName
        );
    }

    /**
     * `ROLLBACK TO SAVEPOINT` + `RELEASE` — Postgres's own recovery
     * from an aborted scope, skipped when the transaction is doomed
     * beyond it: the session is settled or lost, or the abort is a
     * class-40 failure, which taints the physical transaction and
     * must reach the outermost caller intact. A recovery failure is
     * logged and never masks the error that triggered it.
     */
    private async recoverScopeAfterFailure(
        session: TransactionSession,
        savepointName: string,
        scopeDepth: number
    ): Promise<void>
    {
        const isDoomedBeyondRecovery = session.isSettled
            || session.hasConnectionClassAbort
            || (session.isAborted && TransactionRunner.isRetryableFailure(session.abortedCause));

        if (isDoomedBeyondRecovery)
        {
            log().channel("Database").debug(
                `Savepoint '${savepointName}' on '${this.connectionName}' exits without recovery — the ` +
                `transaction is doomed beyond savepoint rollback (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );

            return;
        }

        try
        {
            const rollbackToStatement = this.dialect.composeRollbackToSavepointStatement(savepointName);
            const releaseStatement = this.dialect.composeReleaseSavepointStatement(savepointName);

            await session.executeStatement(
                rollbackToStatement,
                TransactionRunner.controlStatementContext(rollbackToStatement, "recovery")
            );
            await session.executeStatement(
                releaseStatement,
                TransactionRunner.controlStatementContext(releaseStatement, "recovery")
            );
            session.clearAbortedStateAfterSavepointRecovery();

            log().channel("Database").debug(
                `Savepoint '${savepointName}' rolled back on '${this.connectionName}' — the transaction ` +
                `continues (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );
        }
        catch (recoveryFailure)
        {
            log().channel("Database").warn(
                `Rolling back to savepoint '${savepointName}' on '${this.connectionName}' failed — the ` +
                `transaction stays aborted; the original error still propagates.`,
                {
                    connection: this.connectionName,
                    savepoint: savepointName,
                    error: recoveryFailure instanceof Error ? recoveryFailure.message : String(recoveryFailure),
                }
            );
        }
    }

    /**
     * Execute the dialect's begin recipe directly on the fresh
     * connection — the callback has not started, so nothing races the
     * queue. A recipe failure leaves a possibly-open transaction (the
     * `begin` may have succeeded before a timeout statement failed),
     * so the connection is marked dead and released for eviction —
     * never returned warm.
     */
    private async runBeginRecipeOrEvict(
        session: TransactionSession,
        pool: ConnectionPool,
        pooledConnection: PooledConnection,
        beginModes: TransactionBeginModes
    ): Promise<void>
    {
        try
        {
            for (const beginStatement of this.dialect.composeBeginStatements(beginModes))
            {
                await pooledConnection.driverConnection.execute(beginStatement);
            }
        }
        catch (beginFailure)
        {
            session.markConnectionDeadForFailedBegin(beginFailure);
            await pool.release(pooledConnection);
            throw beginFailure;
        }
    }

    private async registerWithLeakNetWhenFramed(
        handle: ManualDatabaseTransaction,
        session: TransactionSession
    ): Promise<void>
    {
        if (RequestScope.hasActiveFrame() === false)
        {
            return;
        }

        const activeFrame = RequestScope.currentFrame();

        if (activeFrame === null)
        {
            return;
        }

        const store = activeFrame.requestScopedInstanceStore;
        const requestState = await this.container.resolve(DatabaseRequestState, store);

        requestState.registerOpenManualTransaction(handle, store);
        session.bindSettledCleanup(() =>
        {
            requestState.clearSettledManualTransaction(handle);
        });
    }

    private async runAfterCommitHooks(
        hooks: readonly TransactionHook[],
        failureMode: AfterCommitHookFailureMode,
        connectionName: string
    ): Promise<void>
    {
        for (const [hookIndex, hook] of hooks.entries())
        {
            try
            {
                await hook();
            }
            catch (hookFailure)
            {
                if (failureMode === AfterCommitHookFailureMode.Throw)
                {
                    throw new AfterCommitHookError(connectionName, hookIndex + 1, { cause: hookFailure });
                }

                log().channel("Database").error(
                    `An afterCommit hook (position ${hookIndex + 1}) on '${connectionName}' failed — the ` +
                    `commit stood; remaining hooks continue (afterCommitHookFailure: "log").`,
                    {
                        connection: connectionName,
                        hookPosition: hookIndex + 1,
                        error: hookFailure instanceof Error ? hookFailure.message : String(hookFailure),
                    }
                );
            }
        }
    }

    private async runAfterRollbackHooks(hooks: readonly TransactionHook[], connectionName: string): Promise<void>
    {
        for (const [hookIndex, hook] of hooks.entries())
        {
            try
            {
                await hook();
            }
            catch (hookFailure)
            {
                // Always logged, never thrown: a throw here would bury
                // the failure that actually rolled the transaction back.
                log().channel("Database").error(
                    `An afterRollback hook (position ${hookIndex + 1}) on '${connectionName}' failed — the ` +
                    `transaction's own outcome is unchanged.`,
                    {
                        connection: connectionName,
                        hookPosition: hookIndex + 1,
                        error: hookFailure instanceof Error ? hookFailure.message : String(hookFailure),
                    }
                );
            }
        }
    }

    /**
     * Loud validation before any socket is touched, naming the
     * offending option. The domains are the honest ones: unions by
     * membership, flags by type, counts and timeouts as non-negative
     * safe integers (`0` keeps its Postgres "disabled" meaning on the
     * timeouts).
     */
    private validateTopLevelOptions(
        options: TransactionOptions | ManualTransactionOptions | undefined,
        pinnedSide: ConnectionSide | null,
        rules: { readonly allowsRetries: boolean }
    ): void
    {
        const candidateRetries = (options as TransactionOptions | undefined)?.retries;

        if (rules.allowsRetries === false && candidateRetries !== undefined)
        {
            throw new TransactionOptionsInvalidError(
                `Transaction option 'retries' is not available on beginTransaction() — retry re-runs a callback ` +
                `from a fresh BEGIN, and a manual transaction has no callback to re-run. Use db().transaction() ` +
                `for automatic class-40 retry.`,
                { optionName: "retries" }
            );
        }

        if (candidateRetries !== undefined)
        {
            this.validateNonNegativeSafeIntegerOption("retries", candidateRetries);
        }

        if (options?.isolation !== undefined && Object.values(IsolationLevel).includes(options.isolation) === false)
        {
            throw new TransactionOptionsInvalidError(
                `Transaction option 'isolation' must be one of the IsolationLevel values ` +
                `("read committed", "repeatable read", "serializable").`,
                { optionName: "isolation" }
            );
        }

        if (options?.readOnly !== undefined && typeof options.readOnly !== "boolean")
        {
            throw new TransactionOptionsInvalidError(
                `Transaction option 'readOnly' must be a boolean.`,
                { optionName: "readOnly" }
            );
        }

        if (options?.deferrable !== undefined && typeof options.deferrable !== "boolean")
        {
            throw new TransactionOptionsInvalidError(
                `Transaction option 'deferrable' must be a boolean.`,
                { optionName: "deferrable" }
            );
        }

        this.validateOptionalTimeoutOption("statementTimeoutMs", options?.statementTimeoutMs);
        this.validateOptionalTimeoutOption("lockTimeoutMs", options?.lockTimeoutMs);
        this.validateOptionalTimeoutOption("idleInTransactionTimeoutMs", options?.idleInTransactionTimeoutMs);

        if (
            options?.afterCommitHookFailure !== undefined
            && Object.values(AfterCommitHookFailureMode).includes(options.afterCommitHookFailure) === false
        )
        {
            throw new TransactionOptionsInvalidError(
                `Transaction option 'afterCommitHookFailure' must be "log" or "throw".`,
                { optionName: "afterCommitHookFailure" }
            );
        }

        if (options?.deferrable === true
            && (options.isolation !== IsolationLevel.Serializable || options.readOnly !== true))
        {
            throw new TransactionOptionsInvalidError(
                `Transaction option 'deferrable' requires isolation: IsolationLevel.Serializable AND ` +
                `readOnly: true — the only combination Postgres gives it meaning. Anything else would be a ` +
                `silently ignored setting.`,
                { optionName: "deferrable" }
            );
        }

        if (pinnedSide === ConnectionSide.Read && options?.readOnly !== true)
        {
            throw new TransactionOptionsInvalidError(
                `A read-pinned transaction requires readOnly: true — a write-mode transaction on the read side ` +
                `is a lie the server would reject one statement at a time. Declare the mode: ` +
                `db().read.transaction(work, { readOnly: true }).`,
                { optionName: "readOnly" }
            );
        }
    }

    /**
     * A nested `transaction()` cannot change the physical transaction
     * it joins: options must be absent or equal to the transaction's
     * resolved values, and `retries` — whatever its value — is refused
     * outright, because a savepoint scope cannot re-run its
     * transaction. The config `defaultRetries` is consulted only at
     * the outermost scope, so it can never trip this rule.
     */
    private validateNestedScopeOptions(
        options: TransactionOptions | undefined,
        activeSession: TransactionSession
    ): void
    {
        if (options === undefined)
        {
            return;
        }

        if (options.retries !== undefined)
        {
            throw new TransactionOptionsInvalidError(
                `'retries' is only honoured on the outermost transaction — remove it from this nested ` +
                `transaction() call and set the retry policy on the outermost call or via ` +
                `'database.transactions.defaultRetries'; if this scope is a deliberate partial-failure ` +
                `boundary, write it as trx.savepoint(...), which carries no options at all.`,
                { optionName: "retries" }
            );
        }

        const outerModes = activeSession.beginModes;

        this.requireAbsentOrEqualNestedOption("isolation", options.isolation, outerModes.isolation);
        this.requireAbsentOrEqualNestedOption("readOnly", options.readOnly, outerModes.readOnly);
        this.requireAbsentOrEqualNestedOption("deferrable", options.deferrable, outerModes.deferrable);
        this.requireAbsentOrEqualNestedOption("statementTimeoutMs", options.statementTimeoutMs, outerModes.statementTimeoutMs);
        this.requireAbsentOrEqualNestedOption("lockTimeoutMs", options.lockTimeoutMs, outerModes.lockTimeoutMs);
        this.requireAbsentOrEqualNestedOption(
            "idleInTransactionTimeoutMs",
            options.idleInTransactionTimeoutMs,
            outerModes.idleInTransactionTimeoutMs
        );
        this.requireAbsentOrEqualNestedOption(
            "afterCommitHookFailure",
            options.afterCommitHookFailure,
            activeSession.afterCommitHookFailureMode
        );
    }

    private requireAbsentOrEqualNestedOption(
        optionName: string,
        nestedValue: unknown,
        outerResolvedValue: unknown
    ): void
    {
        if (nestedValue === undefined || nestedValue === outerResolvedValue)
        {
            return;
        }

        const describeOuterValue = outerResolvedValue === null || outerResolvedValue === false
            ? "(not set on the transaction)"
            : String(outerResolvedValue);

        throw new TransactionOptionsInvalidError(
            `Transaction option '${optionName}' on a nested transaction() call must be absent or equal to the ` +
            `transaction it joins — a nested scope cannot change the physical transaction. Nested value: ` +
            `${String(nestedValue)}; transaction's value: ${describeOuterValue}.`,
            { optionName }
        );
    }

    private validateOptionalTimeoutOption(optionName: string, candidateValue: number | undefined): void
    {
        if (candidateValue === undefined)
        {
            return;
        }

        this.validateNonNegativeSafeIntegerOption(optionName, candidateValue);
    }

    private validateNonNegativeSafeIntegerOption(optionName: string, candidateValue: unknown): void
    {
        if (typeof candidateValue === "number" && Number.isSafeInteger(candidateValue) && candidateValue >= 0)
        {
            return;
        }

        throw new TransactionOptionsInvalidError(
            `Transaction option '${optionName}' must be a non-negative safe integer (received ` +
            `${String(candidateValue)}).`,
            { optionName }
        );
    }

    /**
     * The validated options collapsed to what the dialect emits —
     * per-call timeouts win over the configured
     * `database.transactions.idleInTransactionTimeoutMs` default;
     * the other two timeouts have no config-level default.
     */
    private resolveBeginModes(options: TransactionOptions | ManualTransactionOptions | undefined): TransactionBeginModes
    {
        return {
            isolation: options?.isolation ?? null,
            readOnly: options?.readOnly === true,
            deferrable: options?.deferrable === true,
            statementTimeoutMs: options?.statementTimeoutMs ?? null,
            lockTimeoutMs: options?.lockTimeoutMs ?? null,
            idleInTransactionTimeoutMs: options?.idleInTransactionTimeoutMs ?? this.configuredIdleInTransactionTimeoutMs,
        };
    }

    private poolForSide(side: ConnectionSide): ConnectionPool
    {
        if (side === ConnectionSide.Read && this.readPool !== null)
        {
            return this.readPool;
        }

        return this.writePool;
    }

    private computeBackoffDelayMs(attemptNumber: number): number
    {
        const exponentialCeilingMs = Math.min(
            TransactionRunner.RETRY_MAX_DELAY_MS,
            TransactionRunner.RETRY_BASE_DELAY_MS * 2 ** (attemptNumber - 1)
        );

        return Math.round(Math.random() * exponentialCeilingMs);
    }

    private warnIfRetryAbandoned(
        attemptContext: AttemptContext,
        newFailure: unknown,
        lastRetryableFailure: DeadlockDetectedError | SerializationFailureError | null
    ): void
    {
        if (attemptContext.attemptNumber === 1 || lastRetryableFailure === null)
        {
            return;
        }

        log().channel("Database").warn(
            `Retrying the transaction on '${this.connectionName}' was abandoned: attempt ` +
            `${attemptContext.attemptNumber} failed with ` +
            `${newFailure instanceof Error ? newFailure.name : "a non-Error value"} while retrying ` +
            `${lastRetryableFailure.name} — the new failure propagates unchanged.`,
            {
                connection: this.connectionName,
                attempt: attemptContext.attemptNumber,
                abandonedRetryOf: lastRetryableFailure.name,
                error: newFailure instanceof Error ? newFailure.message : String(newFailure),
            }
        );
    }

    private warnRetryExhaustionIfRetriesWereOn(
        resolvedRetries: number,
        attemptCount: number,
        runStartedAtMs: number
    ): void
    {
        if (resolvedRetries === 0)
        {
            return;
        }

        log().channel("Database").warn(
            `Transaction on '${this.connectionName}' exhausted its retries — ${attemptCount} attempt(s) over ` +
            `${Math.round(performance.now() - runStartedAtMs)}ms; the final class-40 error propagates unchanged.`,
            {
                connection: this.connectionName,
                attempts: attemptCount,
                totalMs: Math.round(performance.now() - runStartedAtMs),
            }
        );
    }

    private logBegin(session: TransactionSession, context: { attemptNumber: number; manual: boolean }): void
    {
        log().channel("Database").debug(
            `Transaction began on '${session.connectionName}' (${session.side})` +
            `${context.manual ? " — manual handle" : ""}${context.attemptNumber > 1 ? ` — attempt ${context.attemptNumber}` : ""}.`,
            {
                connection: session.connectionName,
                side: session.side,
                isolation: session.beginModes.isolation,
                readOnly: session.beginModes.readOnly,
                attempt: context.attemptNumber,
                manual: context.manual,
            }
        );
    }

    /**
     * The settle line, plus the slow-transaction warning when the
     * span crosses `database.logging.slowTransactionMs` — span,
     * counts, and sides only, never statement text.
     */
    private logSettled(
        session: TransactionSession,
        outcome: "committed" | "rolled back",
        attemptContext: AttemptContext
    ): void
    {
        const spanMs = Math.round(performance.now() - session.startedAtMonotonicMs);

        log().channel("Database").debug(
            `Transaction ${outcome} on '${session.connectionName}' (${session.side}) — ` +
            `${session.statementTotal} statement(s), ${spanMs}ms.`,
            {
                connection: session.connectionName,
                side: session.side,
                outcome,
                statementCount: session.statementTotal,
                durationMs: spanMs,
                retryCount: attemptContext.retryCount,
            }
        );

        if (this.slowTransactionThresholdMs === null || spanMs <= this.slowTransactionThresholdMs)
        {
            return;
        }

        log().channel("Database").warn(
            `Slow transaction on '${session.connectionName}' (${session.side}): ${spanMs}ms ` +
            `(threshold ${this.slowTransactionThresholdMs}ms).`,
            {
                connection: session.connectionName,
                side: session.side,
                durationMs: spanMs,
                statementCount: session.statementTotal,
                retryCount: attemptContext.retryCount,
            }
        );
    }

    private static controlStatementContext(
        statement: CompiledStatement,
        guard: TransactionStatementContext["guard"]
    ): TransactionStatementContext
    {
        return {
            sqlForLog: statement.text,
            parameterCount: statement.parameters.length,
            overriddenPinnedSide: null,
            guard,
            countsTowardStatementTotal: false,
        };
    }

    private static isRetryableFailure(failure: unknown): failure is DeadlockDetectedError | SerializationFailureError
    {
        return failure instanceof DeadlockDetectedError || failure instanceof SerializationFailureError;
    }
}
