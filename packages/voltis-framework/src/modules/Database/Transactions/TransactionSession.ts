import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { PooledConnectionState } from "#voltis/modules/Database/Types/PooledConnectionState";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SavepointScopeContext } from "#voltis/modules/Database/Transactions/SavepointScopeContext";
import { SavepointScopeFrame } from "#voltis/modules/Database/Transactions/SavepointScopeFrame";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { TransactionStreamOpenError } from "#voltis/modules/Database/Errors/TransactionStreamOpenError";
import { StatementAnnotator } from "#voltis/modules/Database/Query/Execution/StatementAnnotator";
import { StreamSlot } from "#voltis/modules/Database/Transactions/StreamSlot";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionPool } from "#voltis/modules/Database/Pool/ConnectionPool";
import type { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseTransaction } from "#voltis/modules/Database/Transactions/DatabaseTransaction";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";
import type { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import type { SavepointScopeWork } from "#voltis/modules/Database/Types/SavepointScopeConflictDetails";
import type { StatementDescription } from "#voltis/modules/Database/Query/Execution/Types/StatementDescription";
import type { TransactionBeginModes } from "#voltis/modules/Database/Types/TransactionBeginModes";
import type { TransactionHook } from "#voltis/modules/Database/Types/TransactionHook";
import type { TransactionPlacedWork } from "#voltis/modules/Database/Types/TransactionPlacedWork";
import type { TransactionCommitListener, TransactionCommitOutcome } from "#voltis/modules/Database/Types/TransactionCommitListener";
import type { TransactionRollbackListener } from "#voltis/modules/Database/Types/TransactionRollbackListener";
import type { TransactionRunner } from "#voltis/modules/Database/Transactions/TransactionRunner";
import type { TransactionStatementContext } from "#voltis/modules/Database/Types/TransactionStatementContext";

type TransactionSessionDependencies = {
    readonly connectionName: string;
    readonly pool: ConnectionPool;
    readonly pooledConnection: PooledConnection;
    readonly side: ConnectionSide;
    readonly beginModes: TransactionBeginModes;
    readonly afterCommitHookFailureMode: AfterCommitHookFailureMode;
    readonly slowQueryThresholdMs: number | null;

    /** Optional so a hand-built session (the two test bags) annotates nothing; the runner always passes the entry's. */
    readonly annotator?: StatementAnnotator;

    /**
     * The runner that opened the session, which the unit of work opens
     * its flush scopes through.
     */
    readonly runner: TransactionRunner;
};

/**
 * A hook or rollback listener with the savepoint scope whose work
 * registered it — `null` at the transaction's top level. A scope's
 * rollback settles exactly what was registered in it, or in a scope
 * inside it.
 */
type ScopedRegistration<Registered> = {
    readonly registered: Registered;
    readonly scope: SavepointScopeFrame | null;
};

/** How `openSavepointScope()` opens a scope. */
type OpenSavepointScopeOptions = {
    /**
     * Whether work from outside the scope waits until it ends instead of
     * being refused — true only for the unit of work's flush.
     */
    readonly queuesOutsideWork: boolean;
};

/**
 * The live state machine of ONE physical transaction — everything the
 * runner and the ambient query path drive that must stay OFF the
 * userland handle's compile-time surface (`DatabaseTransaction` is the
 * facade over this class; TypeScript has no friend access, so the
 * internal surface lives here instead of as public methods on the
 * exported handle type).
 *
 * It owns: the held pooled connection; the serialised execution queue
 * (a promise chain — every statement, ambient and control alike, runs
 * one-at-a-time in arrival order, which is what makes aborted-state
 * tracking race-free under `Promise.all` inside a callback); the
 * aborted and settled states with their typed guards; the savepoint
 * name counter and the stack of open savepoint scopes, with the rule
 * that only work from the innermost one may run — work from outside the
 * unit of work's open flush waits for it instead of being refused; the
 * hook queues and the rollback-listener journal, each entry tagged
 * with the scope that registered it, beside the transaction's own
 * rollback and commit listeners, which no scope tags; and the
 * per-statement observability (slow-query reporting with
 * `inTransaction: true`, the warn-once pin-override report). The
 * `TransactionRunner` remains the only composer and sender of BEGIN /
 * COMMIT / ROLLBACK / SAVEPOINT text — this class executes what it is
 * handed.
 */
export class TransactionSession
{
    /**
     * What a slow or pin-overriding `unsafeRaw` logs in place of its
     * statement text — its interpolated values ARE the text, so the
     * real text never reaches the log stream. Mirrors the connection
     * layer's constant; the redaction invariant is family-wide.
     */
    public static readonly UNSAFE_RAW_SLOW_LOG_TEXT: string = "[unsafeRaw statement — text withheld from logs]";

    public readonly connectionName: string;
    public readonly pool: ConnectionPool;
    public readonly pooledConnection: PooledConnection;
    public readonly side: ConnectionSide;
    public readonly beginModes: TransactionBeginModes;
    public readonly afterCommitHookFailureMode: AfterCommitHookFailureMode;
    public readonly startedAtMonotonicMs: number;

    /** Every statement this session sends — the stream lease's cursor open included — passes through it last. */
    public readonly annotator: StatementAnnotator;

    /** The runner that opened the session. */
    public readonly runner: TransactionRunner;

    private readonly slowQueryThresholdMs: number | null;

    private executionQueueTail: Promise<unknown> = Promise.resolve();
    private boundHandle: DatabaseTransaction | null = null;
    private abortedCauseError: unknown = null;
    private hasConnectionClassAbortState = false;
    private settlingOutcome: "committed" | "rolled back" | null = null;
    private streamSlot: StreamSlot | null = null;
    private settledCleanup: (() => void) | null = null;
    private savepointNameCounter = 0;
    private executedStatementTotal = 0;
    private hasWarnedPinOverride = false;
    private terminalStatementSent = false;

    /**
     * Innermost last. A scope leaves the stack when it ends, or when it
     * is abandoned because the scope around it ended first.
     */
    private readonly openSavepointScopes: SavepointScopeFrame[] = [];
    private readonly afterCommitHooks: ScopedRegistration<TransactionHook>[] = [];
    private readonly afterRollbackHooks: ScopedRegistration<TransactionHook>[] = [];
    private readonly rollbackListeners: ScopedRegistration<TransactionRollbackListener>[] = [];

    // Transaction-level, never tagged with a scope: these listeners
    // settle state built across the whole transaction, and only the
    // transaction's own end runs or drops them.
    private readonly transactionRollbackListeners: TransactionRollbackListener[] = [];
    private readonly commitListeners: TransactionCommitListener[] = [];

    public constructor(dependencies: TransactionSessionDependencies)
    {
        this.connectionName = dependencies.connectionName;
        this.pool = dependencies.pool;
        this.pooledConnection = dependencies.pooledConnection;
        this.side = dependencies.side;
        this.beginModes = dependencies.beginModes;
        this.afterCommitHookFailureMode = dependencies.afterCommitHookFailureMode;
        this.slowQueryThresholdMs = dependencies.slowQueryThresholdMs;
        this.annotator = dependencies.annotator ?? StatementAnnotator.disabled();
        this.runner = dependencies.runner;
        this.startedAtMonotonicMs = performance.now();
    }

    /**
     * The runner constructs the session first and the handle over it,
     * then binds — the one two-step in the wiring, guarded loud so a
     * construction-order regression cannot hand out a handle-less
     * session.
     */
    public bindHandle(handle: DatabaseTransaction): void
    {
        this.boundHandle = handle;
    }

    public get handle(): DatabaseTransaction
    {
        if (this.boundHandle === null)
        {
            throw new Error("TransactionSession has no bound handle — the runner must bind one at construction.");
        }

        return this.boundHandle;
    }

    /** True from settle initiation — new work is refused from that moment. */
    public get isSettled(): boolean
    {
        return this.settlingOutcome !== null;
    }

    /** How the session settled — `null` while it is still live. */
    public get settledOutcome(): "committed" | "rolled back" | null
    {
        return this.settlingOutcome;
    }

    public get isAborted(): boolean
    {
        return this.abortedCauseError !== null;
    }

    public get abortedCause(): unknown
    {
        return this.abortedCauseError;
    }

    /**
     * A connection-class failure dooms the transaction beyond every
     * recovery: there is no session to send `ROLLBACK` — or
     * `ROLLBACK TO SAVEPOINT` — to.
     */
    public get hasConnectionClassAbort(): boolean
    {
        return this.hasConnectionClassAbortState;
    }

    /** True while one of this transaction's streams holds the session's statement queue. */
    public get hasOpenStream(): boolean
    {
        return this.streamSlot !== null;
    }

    public get statementTotal(): number
    {
        return this.executedStatementTotal;
    }

    public get savepointDepth(): number
    {
        return this.openSavepointScopes.length;
    }

    /** The outermost savepoint scope still open — `null` when none is. */
    public get outermostOpenScope(): SavepointScopeFrame | null
    {
        return this.openSavepointScopes.at(0) ?? null;
    }

    /**
     * True once the terminal statement went to the driver. A COMMIT
     * that failed with the connection lost is ambiguous only when it
     * was sent: one never sent cannot have committed anything.
     */
    public get wasTerminalStatementSent(): boolean
    {
        return this.terminalStatementSent;
    }

    /**
     * The typed refusal every new unit of work runs first — in guard
     * order: connection-class doom (the honest story even after a
     * failed terminal statement), settled, then aborted.
     */
    public assertUsableForNewWork(): void
    {
        if (this.hasConnectionClassAbortState)
        {
            throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
        }

        if (this.settlingOutcome !== null)
        {
            throw new TransactionSettledError(this.connectionName, this.settlingOutcome, "handle use");
        }

        if (this.abortedCauseError !== null)
        {
            throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
        }
    }

    /**
     * Execute one compiled statement on the held connection, through
     * the serialised queue. Two guards with two different jobs: the
     * ENQUEUE-time guard owns the settled state (a lazy `PendingQuery`
     * consumed after settlement throws here without ever queueing,
     * while work legally queued before settlement stays ahead of the
     * terminal statement in arrival order); the EXECUTION-time
     * re-check owns the aborted state, because a statement queued
     * while healthy must observe a predecessor's failure
     * (`Promise.all` inside the callback) rather than run against the
     * server's 25P02 state.
     */
    public executeStatement(
        statement: CompiledStatement,
        context: TransactionStatementContext
    ): Promise<DriverQueryResult>
    {
        const blockingFlushScope = context.guard === "guarded" ? this.flushScopeBlockingCaller() : null;

        if (blockingFlushScope !== null)
        {
            // Work beside the unit of work's flush waits for it, then
            // comes back through this door under the rules as they then
            // stand.
            return blockingFlushScope.waitUntilEnded().then(() => this.executeStatement(statement, context));
        }

        this.guardStatement(context.guard);
        this.reportPinOverrideIfAny(context);

        return this.enqueue(async () =>
        {
            this.guardStatementAtExecution(context.guard);

            const startedAtMs = performance.now();

            try
            {
                const result = await this.pooledConnection.driverConnection.execute(this.annotator.annotate(statement));

                if (context.countsTowardStatementTotal)
                {
                    this.executedStatementTotal += 1;
                }

                // A committed transaction's temp table or session SET
                // survives it, so the flag travels to the release
                // hygiene. A rolled-back transaction discards the state
                // and the record stays — one spare reset, the fail-safe
                // direction.
                if (statement.dirtiesSessionState === true)
                {
                    this.pooledConnection.markSessionDirty();
                }

                return result;
            }
            catch (statementFailure)
            {
                this.recordStatementFailure(statementFailure);
                throw statementFailure;
            }
            finally
            {
                this.reportSlowStatementIfOverThreshold(context, performance.now() - startedAtMs);
            }
        });
    }

    /**
     * The `unsafeRaw` path inside a transaction — simple protocol,
     * text withheld from every log site because the text is where its
     * values live.
     */
    public executeRawStatement(sqlText: string, options: { readonly overriddenPinnedSide: ConnectionSide | null }): Promise<void>
    {
        const context: TransactionStatementContext = {
            sqlForLog: TransactionSession.UNSAFE_RAW_SLOW_LOG_TEXT,
            parameterCount: 0,
            overriddenPinnedSide: options.overriddenPinnedSide,
            guard: "guarded",
            countsTowardStatementTotal: true,
        };
        const blockingFlushScope = this.flushScopeBlockingCaller();

        if (blockingFlushScope !== null)
        {
            return blockingFlushScope.waitUntilEnded().then(() => this.executeRawStatement(sqlText, options));
        }

        this.guardStatement(context.guard);
        this.reportPinOverrideIfAny(context);

        return this.enqueue(async () =>
        {
            this.guardStatementAtExecution(context.guard);

            const startedAtMs = performance.now();

            try
            {
                await this.pooledConnection.driverConnection.executeRaw(this.annotator.annotateRawText(sqlText));
                this.executedStatementTotal += 1;
                // Always-dirty surface: a raw script's session effects
                // are arbitrary and unscannable.
                this.pooledConnection.markSessionDirty();
            }
            catch (statementFailure)
            {
                this.recordStatementFailure(statementFailure);
                throw statementFailure;
            }
            finally
            {
                this.reportSlowStatementIfOverThreshold(context, performance.now() - startedAtMs);
            }
        });
    }

    /**
     * Claim the session's ONE stream slot — at a stream's FIRST PULL,
     * never at its creation, so a stream that is built and never
     * iterated holds nothing. While the slot is held every other
     * statement is refused at the door
     * ({@link TransactionStreamOpenError}), because a stream owns the
     * serialised queue until it is consumed or closed and a consumer
     * awaiting a statement inside its own iteration would deadlock
     * itself.
     */
    public claimStreamSlot(statementDescription: StatementDescription): StreamSlot
    {
        this.assertUsableForNewWork();

        if (this.streamSlot !== null)
        {
            throw new TransactionStreamOpenError(this.connectionName);
        }

        this.assertCallerInsideInnermostScope("stream");
        this.streamSlot = new StreamSlot(statementDescription);

        return this.streamSlot;
    }

    /**
     * Release the slot — but only the slot the caller holds, so a
     * control statement that already closed the stream and the
     * stream's own release cannot clear each other's successor.
     */
    public releaseStreamSlot(slot: StreamSlot): void
    {
        if (this.streamSlot === slot)
        {
            this.streamSlot = null;
        }
    }

    /**
     * A stream's own work — opening its cursor, every read, its close
     * — on the session's serialised queue, so a read in flight always
     * completes before whatever is enqueued after it. It deliberately
     * bypasses the stream-open refusal that
     * {@link executeStatement} runs: the slot IS this work's claim on
     * the queue. `allowAborted` is the close path's opt-out — a cursor
     * on an aborted session is exactly what still needs closing.
     */
    public enqueueStreamWork<ResultType>(
        work: () => Promise<ResultType>,
        options: { readonly allowAborted: boolean }
    ): Promise<ResultType>
    {
        if (this.settlingOutcome !== null)
        {
            throw new TransactionSettledError(this.connectionName, this.settlingOutcome, "handle use");
        }

        if (this.hasConnectionClassAbortState)
        {
            throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
        }

        if (options.allowAborted === false && this.abortedCauseError !== null)
        {
            throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
        }

        return this.enqueue(async () =>
        {
            try
            {
                return await work();
            }
            catch (streamFailure)
            {
                this.recordStatementFailure(streamFailure);
                throw streamFailure;
            }
        });
    }

    /**
     * Close an open stream's cursor before a savepoint's control
     * statements run: `ROLLBACK TO SAVEPOINT` and `RELEASE` are
     * statements like any other, and the stream-open refusal would
     * turn a scope exit into a failure. The close is enqueued, so a
     * read in flight finishes first; the slot is surrendered
     * synchronously, so the control statements that follow pass the
     * refusal. The rows the stream would still have produced are gone
     * with the scope either way — the warn says so.
     */
    public async closeOpenStreamBeforeControl(): Promise<void>
    {
        const slot = this.takeStreamSlotForControl("a savepoint boundary");

        if (slot === null || slot.cursor === null)
        {
            return;
        }

        const cursor = slot.cursor;

        try
        {
            await this.enqueue(async () => await cursor.close());
        }
        catch (closeFailure)
        {
            this.reportStreamCloseFailure(closeFailure);
            this.markConnectionDead(closeFailure);
        }
    }

    /**
     * The settle path's twin, called from INSIDE the terminal queue
     * link — so it closes the cursor directly rather than enqueuing
     * behind itself, which would wait on a link that has not run yet.
     * A doomed or dead connection has nothing left to close: a native
     * close waits on a ready signal a terminated backend never sends.
     */
    private async closeStreamSlotForSettlement(): Promise<void>
    {
        const slot = this.takeStreamSlotForControl("its own commit or rollback");

        if (slot === null || slot.cursor === null)
        {
            return;
        }

        if (this.hasConnectionClassAbortState || this.pooledConnection.state === PooledConnectionState.Dead)
        {
            return;
        }

        try
        {
            await slot.cursor.close();
        }
        catch (closeFailure)
        {
            this.reportStreamCloseFailure(closeFailure);
            this.markConnectionDead(closeFailure);
        }
    }

    /**
     * Surrender the slot to a control statement: the stream's lease
     * learns from the token that the cursor is already closed and must
     * not close it again, and the session is free to run statements.
     */
    private takeStreamSlotForControl(controlDescription: string): StreamSlot | null
    {
        const slot = this.streamSlot;

        if (slot === null)
        {
            return null;
        }

        this.streamSlot = null;
        slot.markClosedByControl();

        // The rows the stream already fetched belong to a cursor that
        // no longer exists; dropping them sends its next pull back to
        // the queue, where this session's settled and aborted guards
        // answer honestly instead of a buffer draining in silence.
        slot.stream?.dropFetchedRows();

        log().channel("Database").warn(
            `A stream on '${this.connectionName}' was still open when the transaction reached ${controlDescription} — ` +
            `its cursor is closed and the stream ends there.`,
            {
                connection: this.connectionName,
                sql: slot.statementDescription.sql,
                parameterCount: slot.statementDescription.parameterCount,
            }
        );

        return slot;
    }

    private reportStreamCloseFailure(closeFailure: unknown): void
    {
        log().channel("Database").warn(
            `Closing the transaction's open stream on '${this.connectionName}' failed — the connection is evicted ` +
            `rather than returned with a live cursor on it.`,
            {
                connection: this.connectionName,
                error: ThrownValueDescriber.messageOf(closeFailure),
            }
        );
    }

    /**
     * Settle the session with one terminal statement — `commit` or
     * `rollback` — or with none (`null`) when the connection is
     * already gone and there is no session to send it to. Settlement
     * initiation is what flips {@link isSettled}, so work enqueued
     * after this call is refused while work already queued ahead of
     * the terminal link still runs before it, in arrival order.
     *
     * That ordering is why a `"committed"` settle must pass
     * `rollbackReplacementStatement`: work still queued ahead of the
     * terminal link can abort the session AFTER the settler's
     * synchronous guard passed, and Postgres answers COMMIT inside an
     * aborted block with a SILENT rollback — a `ROLLBACK` command tag
     * and no error — so sending COMMIT would report committed for
     * work the server discarded. The terminal link re-reads the
     * aborted state at ITS turn in the queue and, on abort, sends the
     * replacement ROLLBACK instead, records the honest outcome, and
     * rejects with `TransactionAbortedError` carrying the abort's
     * cause.
     *
     * A failed terminal statement marks the pooled connection DEAD
     * before anything else: a possibly-still-in-transaction session
     * (holding locks, with un-reverted transaction-scoped settings)
     * must be force-evicted at release, never handed warm to the next
     * waiter. The recorded outcome then becomes "rolled back" — the
     * server's own response to a failed COMMIT is to roll the
     * transaction back. (The connection-loss case, where even that is
     * unknown, reports through the connection-class guard instead.)
     * When the REPLACEMENT rollback is what fails, the abort still
     * owns the outcome — the wire failure is warned only, mirroring a
     * caused rollback's wire-failure rule in the settler.
     *
     * A COMMIT is never sent on a connection that is already gone — the
     * driver announced its death, or it was closed — because there is
     * no server session left to commit: the link records "rolled back"
     * and rejects with `ConnectionLostError`, and
     * {@link wasTerminalStatementSent} stays false, so the settler
     * reports a certain rollback rather than an unknown outcome.
     */
    public settleWith(
        terminalStatement: CompiledStatement | null,
        requestedOutcome: "committed" | "rolled back",
        rollbackReplacementStatement: CompiledStatement | null = null
    ): Promise<void>
    {
        // A transaction settles exactly once. The outcome is recorded here,
        // before the terminal statement is even queued, so a second commit or
        // rollback arrives with nothing left to settle — sending COMMIT or
        // ROLLBACK to a connection whose transaction has already ended would
        // either error at the server or silently end an unrelated one. Refuse
        // it loudly with the outcome the first call claimed.
        if (this.settlingOutcome !== null)
        {
            throw new TransactionSettledError(this.connectionName, this.settlingOutcome, "handle use");
        }

        this.settlingOutcome = requestedOutcome;

        return this.enqueue(async () =>
        {
            try
            {
                // A stream still open at settlement holds a cursor on
                // the very connection about to be committed and
                // released; its read (if one is in flight) has already
                // run ahead of this link in arrival order.
                await this.closeStreamSlotForSettlement();

                if (terminalStatement === null)
                {
                    return;
                }

                const abortDiscoveredInQueue =
                    requestedOutcome === "committed"
                    && this.abortedCauseError !== null
                    && rollbackReplacementStatement !== null;

                if (abortDiscoveredInQueue)
                {
                    this.settlingOutcome = "rolled back";
                }

                if (requestedOutcome === "committed" && abortDiscoveredInQueue === false && this.isConnectionGone())
                {
                    this.settlingOutcome = "rolled back";

                    throw this.connectionGoneBeforeCommitError();
                }

                const statementToSend = abortDiscoveredInQueue
                    ? rollbackReplacementStatement
                    : terminalStatement;

                try
                {
                    this.terminalStatementSent = true;
                    await this.pooledConnection.driverConnection.execute(this.annotator.annotate(statementToSend));
                }
                catch (terminalFailure)
                {
                    this.settlingOutcome = "rolled back";
                    this.markConnectionDead(terminalFailure);

                    if (abortDiscoveredInQueue)
                    {
                        // The abort owns the outcome; the replacement's
                        // wire failure is warned only — the corpse is
                        // marked dead above, so eviction still happens.
                        log().channel("Database").warn(
                            `The ROLLBACK sent in COMMIT's place on '${this.connectionName}' failed — the ` +
                            `connection is evicted rather than returned possibly-in-transaction; the abort's ` +
                            `own cause still propagates.`,
                            {
                                connection: this.connectionName,
                                error: ThrownValueDescriber.messageOf(terminalFailure),
                            }
                        );
                        
                        throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
                    }

                    this.recordStatementFailure(terminalFailure);
                    throw terminalFailure;
                }

                if (abortDiscoveredInQueue)
                {
                    throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
                }
            }
            finally
            {
                // Optional call: only the manual path binds a cleanup, so a null
                // slot is legitimate here. Clearing it after keeps the cleanup to
                // exactly one invocation.
                this.settledCleanup?.();
                this.settledCleanup = null;
            }
        });
    }

    /**
     * One cleanup invoked exactly once when the session settles —
     * however it settles. The manual path binds its leak-net
     * de-registration here.
     */
    public bindSettledCleanup(cleanup: () => void): void
    {
        this.settledCleanup = cleanup;
    }

    /**
     * The check an empty `batch()` runs so it refuses exactly as a full
     * one would: the session must be usable, and the caller must be
     * inside the innermost open scope — unless that scope is a flush,
     * which a full batch would wait for rather than be refused by.
     */
    public assertMayOpenSavepointScope(): void
    {
        this.assertUsableForNewWork();

        if (this.flushScopeBlockingCaller() !== null)
        {
            return;
        }

        this.assertCallerInsideInnermostScope("savepoint scope");
    }

    /**
     * Whether an open flush scope makes the caller's work wait. A caller
     * that is not blocked goes on without awaiting anything, so a scope
     * or a stream opens in the same step it was asked for.
     */
    public flushScopeBlocksCaller(): boolean
    {
        return this.flushScopeBlockingCaller() !== null;
    }

    /**
     * Waits while an open flush scope makes the caller's work wait, so a
     * stream's first pull and a new savepoint scope take their turn
     * after it, as a statement does.
     */
    public async waitWhileFlushScopeBlocksCaller(): Promise<void>
    {
        for (
            let blockingFlushScope = this.flushScopeBlockingCaller();
            blockingFlushScope !== null;
            blockingFlushScope = this.flushScopeBlockingCaller()
        )
        {
            await blockingFlushScope.waitUntilEnded();
        }
    }

    /**
     * Open a savepoint scope as the innermost one and return its frame
     * with the next savepoint name — monotonic per session, so a refused
     * scope claims none. The session must be usable and the caller
     * inside the innermost open scope; a caller beside an open flush
     * scope waits with {@link waitWhileFlushScopeBlocksCaller} first.
     * From here until the scope ends, only work from inside it may run;
     * a scope that queues outside work makes the rest wait instead.
     */
    public openSavepointScope(options: OpenSavepointScopeOptions = { queuesOutsideWork: false }): SavepointScopeFrame
    {
        this.assertUsableForNewWork();
        this.assertCallerInsideInnermostScope("savepoint scope");
        this.savepointNameCounter += 1;

        const scope = new SavepointScopeFrame(
            `voltis_savepoint_${this.savepointNameCounter}`,
            this.openSavepointScopes.at(-1) ?? null,
            options.queuesOutsideWork
        );

        this.openSavepointScopes.push(scope);

        return scope;
    }

    /**
     * The scope ended: record how, and take it off the stack. A scope
     * already abandoned is off the stack and stays abandoned.
     */
    public closeSavepointScope(scope: SavepointScopeFrame, ending: "released" | "rolled back"): void
    {
        scope.end(ending);

        const position = this.openSavepointScopes.indexOf(scope);

        if (position === -1)
        {
            return;
        }

        // Nothing should still be open above it — the runner abandons
        // inner scopes before a scope rolls back, and releases only
        // when none is open — but a scope left on the stack would
        // refuse every later statement, so the close clears them too.
        for (const innerScope of this.openSavepointScopes.splice(position).slice(1))
        {
            innerScope.end("abandoned");
        }
    }

    /**
     * The scope opened directly inside `scope` that is still open —
     * `null` when none is.
     */
    public openScopeInside(scope: SavepointScopeFrame): SavepointScopeFrame | null
    {
        const position = this.openSavepointScopes.indexOf(scope);

        if (position === -1)
        {
            return null;
        }

        return this.openSavepointScopes.at(position + 1) ?? null;
    }

    /**
     * `scope` is about to roll back, which destroys every savepoint
     * opened inside it: the scopes still open inside it are abandoned
     * — off the stack, so their remaining work is refused and their
     * own exits send nothing. Returns them, outermost first.
     */
    public abandonScopesInside(scope: SavepointScopeFrame): readonly SavepointScopeFrame[]
    {
        const position = this.openSavepointScopes.indexOf(scope);

        if (position === -1)
        {
            return [];
        }

        const abandonedScopes = this.openSavepointScopes.splice(position + 1);

        for (const abandonedScope of abandonedScopes)
        {
            abandonedScope.end("abandoned");
        }

        return abandonedScopes;
    }

    /**
     * The runner clears the aborted state after a successful
     * `ROLLBACK TO SAVEPOINT` — Postgres's own recovery — and only
     * then. A connection-class doom stays: there is no session left
     * to have recovered.
     */
    public clearAbortedStateAfterSavepointRecovery(): void
    {
        if (this.hasConnectionClassAbortState)
        {
            return;
        }

        this.abortedCauseError = null;
    }

    /**
     * The failed-begin eviction: a begin recipe that failed part-way
     * may have left a transaction open (the `begin` can succeed before
     * a timeout statement fails), so the connection must never return
     * to the pool warm — the runner marks it here before release.
     */
    public markConnectionDeadForFailedBegin(beginFailure: unknown): void
    {
        this.recordStatementFailure(beginFailure);
        this.markConnectionDead(beginFailure);
    }

    public queueAfterCommitHook(hook: TransactionHook): void
    {
        this.queueAfterCommitHookAs(hook, "hook");
    }

    /**
     * Queues a queue push that `TransactionPlacement` placed behind the
     * COMMIT, as `queueAfterCommitHook()` queues a hook, so a refusal of
     * it names a queued job rather than a hook its caller never wrote.
     */
    public queuePushAfterCommit(hook: TransactionHook): void
    {
        this.queueAfterCommitHookAs(hook, "queue push");
    }

    /**
     * Queues what another framework module does once a write it made
     * inside this transaction stands, placed behind the COMMIT by
     * `TransactionPlacement`, so a refusal of it names that work rather
     * than a hook its caller never wrote.
     */
    public queueHeldWorkAfterCommit(hook: TransactionHook): void
    {
        this.queueAfterCommitHookAs(hook, "after-commit work");
    }

    public queueAfterRollbackHook(hook: TransactionHook): void
    {
        this.assertNotSettledForRegistration();
        this.afterRollbackHooks.push(this.registeredInCallerScope(hook, "hook"));
    }

    private queueAfterCommitHookAs(hook: TransactionHook, work: "hook" | TransactionPlacedWork): void
    {
        this.assertNotSettledForRegistration();
        this.afterCommitHooks.push(this.registeredInCallerScope(hook, work));
    }

    /** Hand the queue to the settler and clear it — hooks run at most once. */
    public drainAfterCommitHooks(): readonly TransactionHook[]
    {
        return this.afterCommitHooks.splice(0).map((registration) => registration.registered);
    }

    public drainAfterRollbackHooks(): readonly TransactionHook[]
    {
        return this.afterRollbackHooks.splice(0).map((registration) => registration.registered);
    }

    /**
     * `scope` rolled back: discard the hooks registered by its work or
     * by work in a scope inside it — side effects for work Postgres
     * just discarded, exactly as a retried attempt discards its queue.
     * Hooks ride the TRANSACTION, so a scope that releases keeps them
     * for the transaction's own settlement. Returns the discarded
     * counts for the runner's debug line.
     */
    public discardHooksRegisteredIn(scope: SavepointScopeFrame): {
        readonly discardedAfterCommitCount: number;
        readonly discardedAfterRollbackCount: number;
    }
    {
        return {
            discardedAfterCommitCount: TransactionSession.removeRegisteredIn(this.afterCommitHooks, scope).length,
            discardedAfterRollbackCount: TransactionSession.removeRegisteredIn(this.afterRollbackHooks, scope).length,
        };
    }

    /**
     * Register a listener that undoes in-memory state built on this
     * transaction's work, tagged with the savepoint scope whose work
     * registers it. It runs at most once, when a rollback undoes that
     * work: the rollback of that scope or of one around it, or the
     * transaction's own, a rollback before a retry included. A
     * successful COMMIT drops it unrun, and so does a COMMIT whose
     * answer was lost with the connection. Accepted on an aborted
     * session, whose rollback is still to come; refused once
     * settlement has begun, when nothing would ever run it, and from a
     * scope that has already rolled back, whose rollback has already
     * run its listeners — so a participant registers before it
     * changes the state the listener undoes. `work` is what that
     * refusal names: the unit of work passes `"unit-of-work change"`,
     * so its message says what the calling code did.
     */
    public registerRollbackListener(
        listener: TransactionRollbackListener,
        work: Extract<SavepointScopeWork, "rollback listener" | "unit-of-work change"> = "rollback listener"
    ): void
    {
        this.assertNotSettledForRegistration();
        this.rollbackListeners.push(this.registeredInCallerScope(listener, work));
    }

    /**
     * `scope` rolled back: run, newest first, the listeners registered
     * by its work or by work in a scope inside it — released ones
     * included — and remove them from the journal. Returns how many
     * ran.
     */
    public runRollbackListenersRegisteredIn(scope: SavepointScopeFrame): number
    {
        const scopeListeners = TransactionSession.removeRegisteredIn(this.rollbackListeners, scope);

        this.runRollbackListeners(
            scopeListeners.map((registration) => registration.registered),
            `savepoint '${scope.savepointName}'`
        );

        return scopeListeners.length;
    }

    /**
     * Register a listener that undoes in-memory state built across this
     * transaction's work when the transaction itself rolls back — a
     * rollback before a retry included. Transaction-level, as a commit
     * listener is: a savepoint scope's rollback leaves it in place, and
     * it runs after every listener `registerRollbackListener()` took,
     * so it meets the state their undos left. A COMMIT drops it unrun,
     * one whose answer was lost with the connection included. Refused
     * once settlement has begun, when nothing would ever run it. The
     * unit of work registers one per transaction it loads objects
     * inside, to let go of the objects it first loaded there.
     */
    public registerTransactionRollbackListener(listener: TransactionRollbackListener): void
    {
        this.assertNotSettledForRegistration();
        this.transactionRollbackListeners.push(listener);
    }

    /**
     * The transaction rolled back: run every listener and empty the
     * journal — the ones tagged with a scope of its work first, newest
     * first, then the transaction's own, newest first. The commit
     * listeners are dropped unrun, since the COMMIT they wait for never
     * comes. Returns how many rollback listeners ran.
     */
    public runAllRollbackListeners(): number
    {
        const scopedListeners = this.rollbackListeners.splice(0);
        const transactionListeners = this.transactionRollbackListeners.splice(0);

        this.commitListeners.length = 0;
        this.runRollbackListeners(scopedListeners.map((registration) => registration.registered), "the transaction");
        this.runRollbackListeners(transactionListeners, "the transaction");

        return scopedListeners.length + transactionListeners.length;
    }

    /**
     * Register a listener that settles in-memory state built across
     * this transaction's work once its COMMIT is sent — acknowledged,
     * or lost with the connection — which is when work left inside the
     * transaction can go nowhere. Transaction-level: a savepoint scope's
     * rollback leaves it in place, the transaction's own rollback drops
     * it unrun. Refused once settlement has begun, when nothing would
     * ever run it. The unit of work registers one per transaction it
     * stages inside, to drop and report what no commit inside took.
     */
    public registerCommitListener(listener: TransactionCommitListener): void
    {
        this.assertNotSettledForRegistration();
        this.commitListeners.push(listener);
    }

    /**
     * The COMMIT was sent: run every commit listener, in registration
     * order, and empty the list. A listener that throws is logged and
     * the rest still run, as a rollback listener's failure is. Returns
     * how many ran.
     */
    public runCommitListeners(outcome: TransactionCommitOutcome): number
    {
        const listeners = this.commitListeners.splice(0);

        for (const listener of listeners)
        {
            try
            {
                listener(outcome);
            }
            catch (listenerFailure)
            {
                log().channel("Database").error(
                    `A commit listener on '${this.connectionName}' failed while settling in-memory state for the ` +
                    `transaction's COMMIT — the remaining listeners still run; the state it covered may no longer ` +
                    `match the database.`,
                    {
                        connection: this.connectionName,
                        outcome: outcome,
                        error: ThrownValueDescriber.messageOf(listenerFailure),
                    }
                );
            }
        }

        return listeners.length;
    }

    /**
     * Empty the journal without running it, the transaction's own
     * rollback listeners with it, when the work it covers may stand:
     * COMMIT succeeded, or COMMIT was sent and its answer lost with the
     * connection, so the outcome is unknown — undoing in-memory state
     * for work that may have committed would invite a duplicate write.
     * Returns how many were dropped.
     */
    public dropRollbackListeners(): number
    {
        return this.rollbackListeners.splice(0).length + this.transactionRollbackListeners.splice(0).length;
    }

    /**
     * The serialised execution queue: each unit chains onto the tail
     * and runs whether its predecessor resolved or rejected — a
     * failed statement must not silently skip its successors, whose
     * own execution-time guards throw the TYPED aborted error
     * instead. The tail copy absorbs each unit's rejection because
     * the caller-facing promise (the return value) is where the
     * failure is reported — the tail exists only to sequence the next
     * unit, and rejecting it too would double-report every failure.
     */
    private enqueue<ResultType>(work: () => Promise<ResultType>): Promise<ResultType>
    {
        const chainedExecution = this.executionQueueTail.then(work, work);

        // Both handlers return `undefined`, each for its own reason. The VALUE is
        // dropped because the tail is a sequencing token, never a result — carrying a
        // statement's rows on it would pin them in memory for as long as the next unit
        // takes to run. The REJECTION is absorbed because the caller already owns this
        // failure on `chainedExecution` above; the tail holds a second reference to the
        // very same error, and leaving that one unhandled would raise an
        // unhandled-rejection warning for a failure that is already being reported.
        this.executionQueueTail = chainedExecution.then(
            () => undefined,
            () => undefined
        );

        return chainedExecution;
    }

    /**
     * The gate both execute paths run — once at enqueue and once
     * inside the queue link — turning a statement's guard mode into
     * the refusal it earns.
     *
     * `"guarded"` covers every user and ambient statement: it defers
     * to {@link assertUsableForNewWork}, then refuses work from
     * outside the innermost open savepoint scope. `"scope-control"`
     * is a scope's own `SAVEPOINT` and its `RELEASE` on success: the
     * same usability check and no scope check, because the runner
     * issues them from the code around the scope. `"recovery"` is the
     * runner's savepoint pair (`ROLLBACK TO SAVEPOINT` + `RELEASE`),
     * which has to be allowed to run against an ABORTED session: that
     * is precisely the state Postgres accepts it in, and refusing it
     * would deny the transaction its only route back to usable. The
     * SETTLED check survives every mode — once the terminal statement
     * is away there is no transaction left to recover into. The
     * connection-class doom needs no check of its own here: the
     * runner's doomed-beyond-recovery test refuses to compose a
     * recovery on a lost session, so that mode never reaches this
     * gate in that state.
     */
    private guardStatement(guardMode: TransactionStatementContext["guard"]): void
    {
        // A stream owns the serialised queue until it is consumed or
        // closed, so any statement issued now would wait behind it —
        // and a consumer awaiting that statement inside its own
        // iteration would deadlock itself. The stream's OWN work never
        // arrives here; it takes {@link enqueueStreamWork}, and the
        // runner surrenders the slot before its control statements.
        if (this.streamSlot !== null)
        {
            throw new TransactionStreamOpenError(this.connectionName);
        }

        if (guardMode === "recovery")
        {
            if (this.settlingOutcome !== null)
            {
                throw new TransactionSettledError(this.connectionName, this.settlingOutcome, "handle use");
            }

            return;
        }

        this.assertUsableForNewWork();

        if (guardMode === "guarded")
        {
            this.assertCallerInsideInnermostScope("statement");
        }
    }

    /**
     * The inside-the-queue-link re-check. It deliberately does NOT
     * check the settled state: a statement that passed the enqueue
     * guard sits AHEAD of any later terminal statement in the chain,
     * and killing it here would break the arrival-order contract for
     * work queued just before settlement. What it must observe is a
     * PREDECESSOR's failure — the aborted state, and the
     * connection-class doom — which only exists once this link's turn
     * comes.
     */
    private guardStatementAtExecution(guardMode: TransactionStatementContext["guard"]): void
    {
        if (this.hasConnectionClassAbortState)
        {
            throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
        }

        if (guardMode !== "recovery" && this.abortedCauseError !== null)
        {
            throw new TransactionAbortedError(this.connectionName, { cause: this.abortedCauseError });
        }
    }

    /**
     * The open flush scope the caller's work must wait for: the
     * innermost open scope, when it queues outside work and the work
     * runs outside it. `null` when nothing makes the caller wait. Read
     * from the raw frame, so a refusal the caller has coming — work
     * from a scope that rolled back — is made once it comes back
     * through the door.
     */
    private flushScopeBlockingCaller(): SavepointScopeFrame | null
    {
        const innermostOpenScope = this.openSavepointScopes.at(-1) ?? null;

        if (innermostOpenScope === null || innermostOpenScope.queuesOutsideWork === false)
        {
            return null;
        }

        const callerScope = SavepointScopeContext.frameFor(this);

        return callerScope !== null && callerScope.isWithin(innermostOpenScope) ? null : innermostOpenScope;
    }

    /**
     * While a savepoint scope is open, only work started inside it may
     * use the transaction: one savepoint stack, ordered by statement,
     * cannot hold two scopes side by side. Checked when work is
     * issued: the queue keeps arrival order, so that is where the work
     * lands.
     */
    private assertCallerInsideInnermostScope(work: SavepointScopeWork): void
    {
        const innermostOpenScope = this.openSavepointScopes.at(-1) ?? null;
        const callerScope = this.resolveCallerScope(work);

        if (innermostOpenScope !== null && callerScope !== innermostOpenScope)
        {
            throw new SavepointScopeConflictError(this.connectionName, {
                conflict: SavepointScopeConflict.OutsideOpenScope,
                work,
                openScope: innermostOpenScope.savepointName,
            });
        }
    }

    /**
     * The open scope the caller's work belongs to — `null` at the
     * transaction's top level. The caller's scope comes from
     * `SavepointScopeContext`. A scope that released is transparent:
     * what it started and did not await carries on in the scope it
     * returned to. One that rolled back or was abandoned refuses its
     * stragglers here, so nothing a failed scope started can use the
     * transaction after it.
     */
    private resolveCallerScope(work: SavepointScopeWork): SavepointScopeFrame | null
    {
        let callerScope = SavepointScopeContext.frameFor(this);

        while (callerScope !== null && callerScope.state !== "open")
        {
            if (callerScope.state === "rolled back" || callerScope.state === "abandoned")
            {
                throw new SavepointScopeConflictError(this.connectionName, {
                    conflict: SavepointScopeConflict.ScopeEnded,
                    work,
                    endedScope: callerScope.savepointName,
                    endedAs: callerScope.state,
                });
            }

            callerScope = callerScope.parent;
        }

        return callerScope;
    }

    /**
     * Tag a hook or listener with the scope whose work registers it. A
     * registration beside an open scope is allowed — it belongs to the
     * registering scope, not the open one — but a failed scope's
     * stragglers are refused, as their statements are: its rollback
     * has already settled what was registered in it.
     */
    private registeredInCallerScope<Registered>(
        registered: Registered,
        work: SavepointScopeWork
    ): ScopedRegistration<Registered>
    {
        this.resolveCallerScope(work);

        return { registered, scope: SavepointScopeContext.frameFor(this) };
    }

    /**
     * Remove, and return in registration order, the entries registered
     * in `scope` or in a scope inside it.
     */
    private static removeRegisteredIn<Registered>(
        registrations: ScopedRegistration<Registered>[],
        scope: SavepointScopeFrame
    ): ScopedRegistration<Registered>[]
    {
        const removedRegistrations: ScopedRegistration<Registered>[] = [];
        const keptRegistrations: ScopedRegistration<Registered>[] = [];

        for (const registration of registrations)
        {
            if (registration.scope !== null && registration.scope.isWithin(scope))
            {
                removedRegistrations.push(registration);
            }
            else
            {
                keptRegistrations.push(registration);
            }
        }

        registrations.splice(0, registrations.length, ...keptRegistrations);

        return removedRegistrations;
    }

    /**
     * Nothing sent now can reach a server session: the driver
     * announced the connection's death, or it was closed.
     */
    private isConnectionGone(): boolean
    {
        return this.pooledConnection.hasDriverAnnouncedDeath
            || this.pooledConnection.state === PooledConnectionState.Closed;
    }

    private connectionGoneBeforeCommitError(): ConnectionLostError
    {
        const deathError = this.pooledConnection.deathError;

        if (deathError instanceof ConnectionLostError)
        {
            return deathError;
        }

        return new ConnectionLostError(
            `the '${this.connectionName}' transaction session`,
            "it closed before COMMIT could be sent, so the transaction rolled back"
        );
    }

    /**
     * A statement failure aborts the CURRENT scope — the first
     * failure is the cause every later `TransactionAbortedError`
     * carries. A connection-class failure additionally dooms the
     * session beyond savepoint recovery and marks the pooled
     * connection dead, so the release path evicts the corpse however
     * the loss surfaced.
     */
    private recordStatementFailure(statementFailure: unknown): void
    {
        if (this.abortedCauseError === null)
        {
            this.abortedCauseError = statementFailure;
        }

        if (statementFailure instanceof ConnectionLostError)
        {
            this.hasConnectionClassAbortState = true;
            this.markConnectionDead(statementFailure);
        }
    }

    /**
     * Newest first, because a later change may build on an earlier
     * one. Never throws: a failing listener is logged and the rest
     * still run, so one participant's failure cannot leave the
     * others' state built on rolled-back work, and a throw here would
     * bury the error that caused the rollback.
     */
    private runRollbackListeners(listeners: readonly TransactionRollbackListener[], rolledBackScope: string): void
    {
        for (const listener of listeners.toReversed())
        {
            try
            {
                listener();
            }
            catch (listenerFailure)
            {
                log().channel("Database").error(
                    `A rollback listener on '${this.connectionName}' failed while undoing in-memory state for ` +
                    `${rolledBackScope} — the remaining listeners still run; the state it covered may no longer ` +
                    `match the database.`,
                    {
                        connection: this.connectionName,
                        rolledBackScope,
                        error: ThrownValueDescriber.messageOf(listenerFailure),
                    }
                );
            }
        }
    }

    private markConnectionDead(failure: unknown): void
    {
        if (this.pooledConnection.state === PooledConnectionState.Dead)
        {
            return;
        }

        // The driver contract translates every failure into the module's
        // taxonomy; the wrap is the belt for a contract violation — the
        // eviction must happen regardless of what was thrown.
        const deathError = failure instanceof DatabaseError
            ? failure
            : new ConnectionLostError(`the '${this.connectionName}' transaction session`, ThrownValueDescriber.textOf(failure));

        this.pooledConnection.markDead(deathError);
    }

    private assertNotSettledForRegistration(): void
    {
        if (this.settlingOutcome !== null)
        {
            throw new TransactionSettledError(this.connectionName, this.settlingOutcome, "handle use");
        }
    }

    /**
     * The ambient-join report for an overridden explicit pin: the
     * FIRST override in a physical transaction warns — the call site
     * is findable from the statement fields — and later ones log at
     * debug, so one reporting loop cannot flood the channel. The
     * redaction line holds here exactly as on the slow-query log:
     * `sqlForLog` is already the withheld-text substitute for
     * `unsafeRaw`.
     */
    private reportPinOverrideIfAny(context: TransactionStatementContext): void
    {
        // A pin that AGREES with the transaction's own side was not
        // overridden — a read-pinned statement inside a read-side
        // transaction is exactly where its pin sent it.
        if (context.overriddenPinnedSide === null || context.overriddenPinnedSide === this.side)
        {
            return;
        }

        const overrideMessage =
            `A '${context.overriddenPinnedSide}'-pinned statement inside the active transaction on ` +
            `'${this.connectionName}' joined the transaction instead — escaping mid-transaction would ` +
            `read data that ignores the transaction's own writes.`;
            
        const overrideContext = {
            connection: this.connectionName,
            overriddenPin: context.overriddenPinnedSide,
            sql: context.sqlForLog,
            parameterCount: context.parameterCount,
        };

        if (this.hasWarnedPinOverride)
        {
            log().channel("Database").debug(overrideMessage, overrideContext);

            return;
        }

        this.hasWarnedPinOverride = true;
        log().channel("Database").warn(overrideMessage, overrideContext);
    }

    /**
     * The connection layer's slow-query line, transaction-flavoured:
     * same redaction (text + parameter COUNT, `unsafeRaw` withheld),
     * plus `inTransaction: true` so a slow statement can be told from
     * a slow pool acquire when reading the channel.
     */
    private reportSlowStatementIfOverThreshold(context: TransactionStatementContext, durationMs: number): void
    {
        if (this.slowQueryThresholdMs === null || durationMs <= this.slowQueryThresholdMs)
        {
            return;
        }

        log().channel("Database").warn(
            `Slow query on '${this.connectionName}' (${this.side}): ${Math.round(durationMs)}ms ` +
            `(threshold ${this.slowQueryThresholdMs}ms).`,
            {
                connection: this.connectionName,
                side: this.side,
                durationMs: Math.round(durationMs),
                sql: context.sqlForLog,
                parameterCount: context.parameterCount,
                inTransaction: true,
            }
        );
    }
}
