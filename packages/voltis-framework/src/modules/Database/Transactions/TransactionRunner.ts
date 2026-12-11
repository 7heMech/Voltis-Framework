import { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import { DatabaseTransaction } from "#voltis/modules/Database/Transactions/DatabaseTransaction";
import { DeadlockDetectedError } from "#voltis/modules/Database/Errors/DeadlockDetectedError";
import { IsolationLevel } from "#voltis/modules/Database/Types/IsolationLevel";
import { ManualDatabaseTransaction } from "#voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SavepointScopeContext } from "#voltis/modules/Database/Transactions/SavepointScopeContext";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import { StatementAnnotator } from "#voltis/modules/Database/Query/Execution/StatementAnnotator";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionOptionsInvalidError } from "#voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { TransactionScope } from "#voltis/modules/Database/Transactions/TransactionScope";
import { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";
import { TransactionSettler } from "#voltis/modules/Database/Transactions/TransactionSettler";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { AttemptContext } from "#voltis/modules/Database/Transactions/TransactionSettler";
import type { SavepointScopeFrame } from "#voltis/modules/Database/Transactions/SavepointScopeFrame";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionPool } from "#voltis/modules/Database/Pool/ConnectionPool";
import type { ManualTransactionOptions, TransactionOptions } from "#voltis/modules/Database/Types/TransactionOptions";
import type { QueryBuilderServices } from "#voltis/modules/Database/Query/Execution/Types/QueryBuilderServices";
import type { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import type { RawSqlCompiler } from "#voltis/modules/Database/Sql/RawSqlCompiler";
import type { ReadWriteRouter } from "#voltis/modules/Database/Internal/ReadWriteRouter";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { SqlDialect } from "#voltis/modules/Database/Sql/SqlDialect";
import type { TaggedSqlCompiler } from "#voltis/modules/Database/Sql/TaggedSqlCompiler";
import type { TransactionBeginModes } from "#voltis/modules/Database/Types/TransactionBeginModes";
import type { TransactionStatementContext } from "#voltis/modules/Database/Types/TransactionStatementContext";

type TransactionRunnerDependencies = {
    readonly connectionName: string;
    readonly writePool: ConnectionPool;
    readonly readPool: ConnectionPool | null;
    readonly router: ReadWriteRouter;
    readonly dialect: SqlDialect;
    readonly rawCompiler: RawSqlCompiler;
    readonly taggedCompiler: TaggedSqlCompiler;
    readonly container: ServiceContainer;

    /**
     * The builder services the connection entry shares; a hand-built
     * runner may omit them, and its handles then refuse the builder
     * verbs with `QueryBuildError` naming the cause.
     */
    readonly queryBuilderServices?: QueryBuilderServices;
    readonly defaultRetries: number;
    readonly configuredIdleInTransactionTimeoutMs: number | null;
    readonly defaultAfterCommitHookFailureMode: AfterCommitHookFailureMode;
    readonly slowQueryThresholdMs: number | null;
    readonly slowTransactionThresholdMs: number | null;

    /** Test seam for the retry backoff wait — production uses a real timer. */
    readonly sleepFn?: (delayMs: number) => Promise<void>;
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
 * for free); the class-40 retry loop with full-jitter backoff; and
 * the manual escape hatch with its leak-net registration. Terminal
 * settlement — commit/rollback guards, release ordering, hook
 * dispatch, the settle log — belongs to ONE collaborator,
 * {@link TransactionSettler}, so the callback and manual paths cannot
 * drift apart rule by rule.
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
    private readonly queryBuilderServices: QueryBuilderServices | null;
    private readonly defaultRetries: number;
    private readonly configuredIdleInTransactionTimeoutMs: number | null;
    private readonly defaultAfterCommitHookFailureMode: AfterCommitHookFailureMode;
    private readonly slowQueryThresholdMs: number | null;
    private readonly sleepFn: (delayMs: number) => Promise<void>;
    private readonly settler: TransactionSettler;
    private readonly annotator: StatementAnnotator;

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
        this.queryBuilderServices = dependencies.queryBuilderServices ?? null;
        this.defaultRetries = dependencies.defaultRetries;
        this.configuredIdleInTransactionTimeoutMs = dependencies.configuredIdleInTransactionTimeoutMs;
        this.defaultAfterCommitHookFailureMode = dependencies.defaultAfterCommitHookFailureMode;
        this.slowQueryThresholdMs = dependencies.slowQueryThresholdMs;
        this.sleepFn = dependencies.sleepFn
            ?? ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
        this.settler = new TransactionSettler({
            connectionName: dependencies.connectionName,
            dialect: dependencies.dialect,
            slowTransactionThresholdMs: dependencies.slowTransactionThresholdMs,
        });
        this.annotator = this.queryBuilderServices?.annotator ?? StatementAnnotator.disabled();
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
                if (TransactionSettler.isRetryableFailure(attemptFailure) === false)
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
            annotator: this.annotator,
            runner: this,
        });
        const handle = new ManualDatabaseTransaction({
            session,
            runner: this,
            rawCompiler: this.rawCompiler,
            taggedCompiler: this.taggedCompiler,
            queryBuilderServices: this.queryBuilderServices,
        });

        session.bindHandle(handle);
        await this.runBeginRecipeOrEvict(session, pool, pooledConnection, beginModes);

        try
        {
            this.logBegin(session, { attemptNumber: 1, manual: true });
            await this.registerWithLeakNetWhenFramed(handle, session);
        }
        catch (armingFailure)
        {
            // The transaction is OPEN on the server and the only handle
            // that could settle it is about to be discarded — a failure
            // to arm the leak net (a store disposed mid-registration, a
            // container shut down mid-resolve) must not itself become
            // the leak. Settle now, then rethrow the arming failure.
            await this.settler.settleRollback(
                session,
                { attemptNumber: 1, willRetryOnClass40: false, retryCount: 0 },
                armingFailure
            );
            throw armingFailure;
        }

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
     * transaction and must reach the outermost caller for retry). A
     * recovered scope runs the rollback listeners registered in it and
     * discards its hooks; a released one leaves both to the scope it
     * returns to.
     *
     * Scopes run one at a time: while this one is open, the session
     * refuses work from outside it, and the scope may not finish while
     * one it started is still open — releasing would destroy that
     * inner savepoint under work still running, so it rolls back and
     * throws `SavepointScopeConflictError` instead. A scope opened
     * beside the unit of work's flush waits for the flush to end.
     */
    public async runSavepointScope<ReturnType>(
        session: TransactionSession,
        work: () => Promise<ReturnType>
    ): Promise<ReturnType>
    {
        return await this.runScope(session, work, false);
    }

    /**
     * The unit of work's flush, as a savepoint scope that makes work
     * from outside it wait until it ends rather than refusing it: a
     * flush runs only its own statements, so nothing outside it can be
     * waiting on it in turn. The commit executor's entry point — the
     * transaction handle has no way to reach it.
     */
    public async runFlushScope<ReturnType>(
        session: TransactionSession,
        work: () => Promise<ReturnType>
    ): Promise<ReturnType>
    {
        return await this.runScope(session, work, true);
    }

    private async runScope<ReturnType>(
        session: TransactionSession,
        work: () => Promise<ReturnType>,
        queuesOutsideWork: boolean
    ): Promise<ReturnType>
    {
        // Only a caller beside the unit of work's flush awaits here: any
        // other opens its scope in the step it was asked for.
        if (session.flushScopeBlocksCaller())
        {
            await session.waitWhileFlushScopeBlocksCaller();
        }

        // Refuses a settled or aborted session, and a caller outside
        // the innermost open scope, before anything is sent. Nothing
        // awaits between the wait above and this, so no other scope can
        // open in between.
        const scope = session.openSavepointScope({ queuesOutsideWork: queuesOutsideWork });
        const savepointName = scope.savepointName;
        const scopeDepth = session.savepointDepth;
        let scopeEnding: "released" | "rolled back" = "rolled back";

        try
        {
            const savepointStatement = this.dialect.composeSavepointStatement(savepointName);

            await session.executeStatement(
                savepointStatement,
                TransactionRunner.controlStatementContext(savepointStatement, "scope-control")
            );

            log().channel("Database").debug(
                `Savepoint '${savepointName}' entered on '${this.connectionName}' (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );

            let workValue: ReturnType;

            try
            {
                // The work runs in this scope's frame, so what it issues,
                // however deep its async graph, is told apart from a
                // sibling's under `Promise.all`, and the hooks and
                // listeners it registers belong to this scope.
                workValue = await SavepointScopeContext.run(session, scope, work);
            }
            catch (workError)
            {
                await this.recoverScopeAfterFailure(session, scope, scopeDepth);
                throw workError;
            }

            if (scope.state === "abandoned")
            {
                // The scope around this one finished first and rolled
                // this one back with it: there is no savepoint left to
                // release, and handing back the work's value would be a
                // lie.
                throw new SavepointScopeConflictError(this.connectionName, {
                    conflict: SavepointScopeConflict.ChildScopeOpen,
                    reportedBy: "inner scope",
                    openScope: savepointName,
                });
            }

            const openInnerScope = session.openScopeInside(scope);

            if (openInnerScope !== null)
            {
                // Releasing would destroy the inner savepoint under work
                // still running, so this scope rolls back instead, and
                // the inner one with it.
                await this.recoverScopeAfterFailure(session, scope, scopeDepth);

                throw new SavepointScopeConflictError(this.connectionName, {
                    conflict: SavepointScopeConflict.ChildScopeOpen,
                    reportedBy: "outer scope",
                    scope: savepointName,
                    openScope: openInnerScope.savepointName,
                });
            }

            if (session.isAborted)
            {
                // The work swallowed its own statement failure inside the
                // scope: its state is rolled back with the savepoint, so
                // returning its value would be a lie — the scope exits
                // aborted, loudly, with the original failure as cause.
                const abortedCause = session.abortedCause;

                await this.recoverScopeAfterFailure(session, scope, scopeDepth);

                // Same rule as the settler's commit refusal: a swallowed
                // class-40 cause exits as ITSELF, so the retry loop's
                // class match still sees it — wrapping it would silently
                // disable the retries the transaction declared.
                if (TransactionSettler.isRetryableFailure(abortedCause))
                {
                    throw abortedCause;
                }

                throw new TransactionAbortedError(this.connectionName, { cause: abortedCause });
            }

            // A stream opened inside the scope still holds the session's
            // queue; the control statements below are statements like
            // any other and would be refused behind it.
            await session.closeOpenStreamBeforeControl();

            const releaseStatement = this.dialect.composeReleaseSavepointStatement(savepointName);

            await session.executeStatement(
                releaseStatement,
                TransactionRunner.controlStatementContext(releaseStatement, "scope-control")
            );
            scopeEnding = "released";

            log().channel("Database").debug(
                `Savepoint '${savepointName}' released on '${this.connectionName}' (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );

            return workValue;
        }
        finally
        {
            session.closeSavepointScope(scope, scopeEnding);
        }
    }

    /**
     * Validate a batch's transaction options exactly as running the
     * batch would — the nested absent-or-equal rules inside an active
     * transaction, the top-level domains otherwise — WITHOUT opening
     * anything. `batch()` calls this for an empty statement list:
     * option validity is data-independent, so an empty list must
     * refuse the same options a full one would instead of resolving
     * in silence.
     */
    public validateBatchTransactionOptions(
        options: TransactionOptions | undefined,
        pinnedSide: ConnectionSide | null
    ): void
    {
        const activeSession = TransactionScope.activeSessionFor(this.connectionName);

        if (activeSession !== null)
        {
            this.validateNestedScopeOptions(options, activeSession);

            // The full-list path guards at savepoint entry — the empty
            // mirror guards here, in the same option-first order, so
            // batch([]) on an aborted ambient transaction, or from
            // outside an open savepoint scope, refuses exactly as
            // batch([row]) would.
            activeSession.assertMayOpenSavepointScope();

            return;
        }

        this.validateTopLevelOptions(options, pinnedSide, { allowsRetries: true });
    }

    /**
     * Settle a manual handle — a thin delegation to the shared
     * settler. `commit()` on a spent handle reports HOW it settled;
     * on an aborted one it is refused WITHOUT settling (the caller
     * still owns `rollback()`, which is always valid after a
     * failure); `rollback()` sends the real statement unless this
     * session is doomed, and a wire failure on it still runs the
     * afterRollback hooks before rethrowing.
     */
    public async settleManualTransaction(session: TransactionSession, verb: "commit" | "rollback"): Promise<void>
    {
        const attemptContext: AttemptContext = { attemptNumber: 1, willRetryOnClass40: false, retryCount: 0 };

        if (verb === "commit")
        {
            await this.settler.settleCommit(session, attemptContext, "manual");

            return;
        }

        await this.settler.settleRollback(session, attemptContext, null);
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
            annotator: this.annotator,
            runner: this,
        });
        const handle = new DatabaseTransaction({
            session,
            runner: this,
            rawCompiler: this.rawCompiler,
            taggedCompiler: this.taggedCompiler,
            queryBuilderServices: this.queryBuilderServices,
        });

        session.bindHandle(handle);
        await this.runBeginRecipeOrEvict(session, pool, pooledConnection, beginModes);

        let callbackValue: ReturnType;

        try
        {
            // Inside the protected region deliberately: once BEGIN has
            // succeeded, ANY failure before settlement — a logging
            // throw included — must roll the open transaction back and
            // release the connection, never leak it.
            this.logBegin(session, { attemptNumber: attemptContext.attemptNumber, manual: false });

            callbackValue = await TransactionScope.runWithSession(
                this.connectionName,
                session,
                async () => await callback(handle)
            );
        }
        catch (callbackError)
        {
            await this.settler.settleRollback(session, attemptContext, callbackError);
            throw callbackError;
        }

        // The settler owns the aborted-commit refusal: a callback that
        // swallowed its failure and returned settles as rolled back and
        // throws the honest error (the retryable cause itself when the
        // swallowed failure was class-40, so the retry loop treats it
        // exactly like an unswallowed one).
        await this.settler.settleCommit(session, attemptContext, "callback");

        return callbackValue;
    }

    /**
     * `ROLLBACK TO SAVEPOINT` + `RELEASE` — Postgres's own recovery
     * from an aborted scope, skipped when the transaction is doomed
     * beyond it: the session is settled or lost, or the abort is a
     * class-40 failure, which taints the physical transaction and
     * must reach the outermost caller intact. A recovery failure is
     * logged and never masks the error that triggered it.
     *
     * Scopes still open inside this one are abandoned first: rolling
     * back to this savepoint destroys theirs, so their remaining work
     * is refused and their own exits send nothing. A scope already
     * abandoned has no savepoint left, and recovers nothing.
     *
     * The scope's rollback listeners run the moment `ROLLBACK TO
     * SAVEPOINT` succeeds, since that is when its work is undone.
     * Otherwise they stay in the journal for the next rollback that
     * undoes that work — an enclosing scope's, or the transaction's
     * own; on a session that has already settled, its settlement has
     * dealt with them.
     */
    private async recoverScopeAfterFailure(
        session: TransactionSession,
        scope: SavepointScopeFrame,
        scopeDepth: number
    ): Promise<void>
    {
        const savepointName = scope.savepointName;

        if (scope.state === "abandoned")
        {
            log().channel("Database").debug(
                `Savepoint '${savepointName}' on '${this.connectionName}' was abandoned when the scope around it ` +
                `ended — nothing left to recover (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );

            return;
        }

        const abandonedScopes = session.abandonScopesInside(scope);

        if (abandonedScopes.length > 0)
        {
            log().channel("Database").debug(
                `Savepoint '${savepointName}' on '${this.connectionName}' is rolling back with ` +
                `${abandonedScopes.length} scope(s) still open inside it — they roll back with it.`,
                {
                    connection: this.connectionName,
                    savepoint: savepointName,
                    depth: scopeDepth,
                    abandonedSavepoints: abandonedScopes.map((abandonedScope) => abandonedScope.savepointName),
                }
            );
        }

        const isDoomedBeyondRecovery = session.isSettled
            || session.hasConnectionClassAbort
            || (session.isAborted && TransactionSettler.isRetryableFailure(session.abortedCause));

        if (isDoomedBeyondRecovery)
        {
            // No hook discard and no listener run here: the scope
            // cannot recover, so the terminal settle owns every queued
            // hook and every listener — when the transaction rolls
            // back, afterRollback hooks registered in this scope still
            // fire and its listeners run with the rest.
            log().channel("Database").debug(
                `Savepoint '${savepointName}' on '${this.connectionName}' exits without recovery — the ` +
                `transaction is doomed beyond savepoint rollback (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );

            return;
        }

        let isUndoneAtServer = false;

        try
        {
            // `ROLLBACK TO SAVEPOINT` destroys any cursor opened inside
            // the scope server-side anyway; closing it first is what
            // lets the recovery statements through the stream-open
            // refusal.
            await session.closeOpenStreamBeforeControl();

            const rollbackToStatement = this.dialect.composeRollbackToSavepointStatement(savepointName);
            const releaseStatement = this.dialect.composeReleaseSavepointStatement(savepointName);

            await session.executeStatement(
                rollbackToStatement,
                TransactionRunner.controlStatementContext(rollbackToStatement, "recovery")
            );
            isUndoneAtServer = true;

            // The scope's work is undone now, whatever RELEASE does
            // next, so the in-memory state built on it is undone too.
            const rollbackListenerCount = session.runRollbackListenersRegisteredIn(scope);

            await session.executeStatement(
                releaseStatement,
                TransactionRunner.controlStatementContext(releaseStatement, "recovery")
            );
            session.clearAbortedStateAfterSavepointRecovery();

            // The scope's work is gone, so its hooks go with it — the
            // per-scope twin of the retry loop's per-attempt discard.
            const discardedHooks = session.discardHooksRegisteredIn(scope);

            if (rollbackListenerCount > 0)
            {
                log().channel("Database").debug(
                    `Savepoint '${savepointName}' on '${this.connectionName}' ran ${rollbackListenerCount} ` +
                    `rollback listener(s) registered inside the rolled-back scope.`,
                    {
                        connection: this.connectionName,
                        savepoint: savepointName,
                        depth: scopeDepth,
                        rollbackListenerCount,
                    }
                );
            }

            if (discardedHooks.discardedAfterCommitCount > 0 || discardedHooks.discardedAfterRollbackCount > 0)
            {
                log().channel("Database").debug(
                    `Savepoint '${savepointName}' on '${this.connectionName}' discarded ` +
                    `${discardedHooks.discardedAfterCommitCount} afterCommit and ` +
                    `${discardedHooks.discardedAfterRollbackCount} afterRollback hook(s) queued inside the ` +
                    `rolled-back scope.`,
                    {
                        connection: this.connectionName,
                        savepoint: savepointName,
                        depth: scopeDepth,
                        discardedAfterCommitCount: discardedHooks.discardedAfterCommitCount,
                        discardedAfterRollbackCount: discardedHooks.discardedAfterRollbackCount,
                    }
                );
            }

            log().channel("Database").debug(
                `Savepoint '${savepointName}' rolled back on '${this.connectionName}' — the transaction ` +
                `continues (depth ${scopeDepth}).`,
                { connection: this.connectionName, savepoint: savepointName, depth: scopeDepth }
            );
        }
        catch (recoveryFailure)
        {
            // Which statement failed decides what stands: a failed
            // ROLLBACK TO left the scope's work in place, while a
            // RELEASE that failed after it found the work already
            // undone, its listeners already run.
            log().channel("Database").warn(
                isUndoneAtServer
                    ? `Savepoint '${savepointName}' on '${this.connectionName}' rolled back, but releasing it ` +
                        `failed — the transaction stays aborted; the original error still propagates.`
                    : `Rolling back to savepoint '${savepointName}' on '${this.connectionName}' failed — the ` +
                        `transaction stays aborted; the original error still propagates.`,
                {
                    connection: this.connectionName,
                    savepoint: savepointName,
                    failedStatement: isUndoneAtServer ? "RELEASE SAVEPOINT" : "ROLLBACK TO SAVEPOINT",
                    error: ThrownValueDescriber.messageOf(recoveryFailure),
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
                await pooledConnection.driverConnection.execute(this.annotator.annotate(beginStatement));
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

        // The engine's own ceiling completes the honest domain: a
        // timeout above it would pass the safe-integer check here and
        // then fail at the server mid-recipe, costing the pooled
        // connection — a server error naming a Postgres parameter
        // instead of this option.
        if (candidateValue > this.dialect.maximumTimeoutSettingMs)
        {
            throw new TransactionOptionsInvalidError(
                `Transaction option '${optionName}' must be at most ${this.dialect.maximumTimeoutSettingMs} ` +
                `(received ${String(candidateValue)}) — the engine's timeout settings are 32-bit values.`,
                { optionName }
            );
        }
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
                error: ThrownValueDescriber.messageOf(newFailure),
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
}
