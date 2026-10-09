import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import { SavepointScopeConflict } from "@voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "@voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";

/**
 * One attempt's place in the retry loop — attempt 1 of a retryless
 * run is `{ attemptNumber: 1, willRetryOnClass40: false, retryCount: 0 }`.
 * The settler reads it to decide hook discard (a retried attempt's
 * hooks are discarded with its rollback; its rollback listeners still
 * run) and to stamp the settle log.
 */
export type AttemptContext = {
    readonly attemptNumber: number;
    readonly willRetryOnClass40: boolean;
    readonly retryCount: number;
};

/**
 * Who owns settlement — the ONE legitimate behavioural difference
 * between the entry points, declared here rather than implied by
 * divergent code paths:
 *
 * - `"callback"`: the runner owns settlement. When the callback
 *   returns on an aborted session, nobody else can end the
 *   transaction — the settler MUST settle it (as rolled back) before
 *   throwing the honest error.
 * - `"manual"`: the caller owns settlement. `commit()` on an aborted
 *   session is refused WITHOUT settling, so the documented
 *   "rollback() is always valid after a failure" contract holds and
 *   the handle can still settle cleanly.
 */
export type SettlementSource = "callback" | "manual";

/**
 * The single terminal-settlement routine for every transaction,
 * whichever API opened it. Every path through this class observes the
 * same rule set:
 *
 * - Guard order: settled first, then aborted — a spent handle always
 *   reports HOW it settled, never a stale aborted state.
 * - A commit on an aborted session never reaches the server: Postgres
 *   answers COMMIT inside an aborted transaction with a silent
 *   ROLLBACK and no error, so sending it would report "committed" for
 *   discarded work and fire afterCommit hooks on a lie.
 * - The rollback statement is skipped ONLY when this session is
 *   doomed (its own connection-class abort, or a driver-announced
 *   death) — an error that merely PASSED THROUGH the callback from
 *   another connection leaves this session healthy, and healthy
 *   sessions always get a real ROLLBACK before release.
 * - Rollback listeners are settled first, as soon as the terminal
 *   statement settles: run, newest first, on every exit that ends
 *   rolled back — a retried attempt's included, so a retry never
 *   starts from in-memory state built on undone work — and dropped
 *   unrun when COMMIT succeeds. They are synchronous and in-memory,
 *   so running them before release holds the connection no longer
 *   than the calls take.
 * - Release comes next, then the settle log, then hooks — the logged
 *   span measures begin-to-settlement, never hook time, and hooks can
 *   never hold a pooled connection.
 * - A failed terminal statement is warned and the corpse evicted
 *   (the session marks itself dead before rethrowing), and the
 *   rollback listeners and afterRollback hooks still run — the
 *   transaction ends rolled back either way, so the undo and the
 *   compensation hooks have the same claim to run.
 * - A commit while a savepoint scope is still open is refused, since
 *   COMMIT would keep that scope's unfinished work: the callback path
 *   rolls the transaction back first; a manual `commit()` refuses
 *   without settling, as on an aborted session.
 * - A COMMIT sent and then lost to connection loss has an UNKNOWN
 *   outcome: the work may stand, so its listeners are dropped unrun —
 *   undoing in-memory state for work that may have committed would
 *   invite a duplicate write — and neither hook queue runs. A COMMIT
 *   never sent, because the connection was already gone, is no such
 *   case: the transaction rolled back with its session, and settles
 *   as rolled back like any other failed COMMIT.
 * - A settled-guard refusal (`TransactionSettledError`) propagates
 *   untouched: it is a caller error, not a wire failure, and none of
 *   the wire-failure handling may run for it.
 */
export class TransactionSettler
{
    private readonly connectionName: string;
    private readonly dialect: SqlDialect;
    private readonly slowTransactionThresholdMs: number | null;

    public constructor(dependencies: {
        readonly connectionName: string;
        readonly dialect: SqlDialect;
        readonly slowTransactionThresholdMs: number | null;
    })
    {
        this.connectionName = dependencies.connectionName;
        this.dialect = dependencies.dialect;
        this.slowTransactionThresholdMs = dependencies.slowTransactionThresholdMs;
    }

    /** The one retryable-failure predicate — class-40, by constructor identity. */
    public static isRetryableFailure(failure: unknown): failure is DeadlockDetectedError | SerializationFailureError
    {
        return failure instanceof DeadlockDetectedError || failure instanceof SerializationFailureError;
    }

    /**
     * Settle as committed — or refuse honestly. Throws
     * `TransactionSettledError` on a spent session,
     * `TransactionAbortedError` (or the retryable cause itself — see
     * below) on an aborted one, and propagates commit wire failures
     * per shape. On success the rollback listeners are dropped, the
     * connection released, the settle line logged, and the afterCommit
     * hooks run.
     *
     * The aborted refusal holds at TWO check points: the synchronous
     * guard below, and the terminal link's own re-check at its turn
     * in the serialised queue — work still queued when the callback
     * returned can abort the session between the two, and COMMIT is
     * never sent to an aborted session either way.
     *
     * The aborted refusal by source: a manual `commit()` at the
     * synchronous guard refuses without settling (the caller still
     * owns `rollback()`); the callback path settles the transaction
     * as rolled back first — the callback has returned, so nobody
     * else can. An abort the QUEUED re-check discovers is already
     * settled (ROLLBACK went in COMMIT's place), so there both
     * sources reject with the transaction rolled back — a manual
     * caller's later `rollback()` is told the outcome honestly. When
     * the swallowed cause is itself class-40, the CAUSE is what the
     * callback path throws, so a swallowed deadlock retries (or
     * exhausts) exactly like an unswallowed one.
     *
     * An open savepoint scope is refused by source in the same shape:
     * COMMIT would keep that scope's unfinished work, so the callback
     * path settles as rolled back and throws
     * `SavepointScopeConflictError`, and a manual `commit()` throws it
     * without settling. One check point is enough here: settlement
     * begins in the same synchronous step, and a settling session
     * refuses new scopes.
     */
    public async settleCommit(
        session: TransactionSession,
        attemptContext: AttemptContext,
        source: SettlementSource
    ): Promise<void>
    {
        if (session.isSettled)
        {
            throw new TransactionSettledError(this.connectionName, session.settledOutcome ?? "rolled back");
        }

        if (session.isAborted)
        {
            const abortedCause = session.abortedCause;

            if (source === "manual")
            {
                throw new TransactionAbortedError(this.connectionName, { cause: abortedCause });
            }

            await this.settleRollback(session, attemptContext, abortedCause);

            if (TransactionSettler.isRetryableFailure(abortedCause))
            {
                throw abortedCause;
            }

            throw new TransactionAbortedError(this.connectionName, { cause: abortedCause });
        }

        const openScope = session.outermostOpenScope;

        if (openScope !== null)
        {
            if (source === "manual")
            {
                throw new SavepointScopeConflictError(this.connectionName, {
                    conflict: SavepointScopeConflict.ScopeOpenAtCommit,
                    openScope: openScope.savepointName,
                    settledAsRolledBack: false,
                });
            }

            const openScopeConflict = new SavepointScopeConflictError(this.connectionName, {
                conflict: SavepointScopeConflict.ScopeOpenAtCommit,
                openScope: openScope.savepointName,
                settledAsRolledBack: true,
            });

            await this.settleRollback(session, attemptContext, openScopeConflict);

            throw openScopeConflict;
        }

        try
        {
            // The replacement ROLLBACK arms the terminal link's own
            // aborted re-check: work still queued ahead of the COMMIT
            // can abort the session after the guard above, and COMMIT
            // must never reach an aborted session (Postgres would roll
            // back SILENTLY while this method reports committed).
            await session.settleWith(
                this.dialect.composeCommitStatement(),
                "committed",
                this.dialect.composeRollbackStatement()
            );
        }
        catch (commitFailure)
        {
            // The exactly-once guard's refusal is a caller error, not a
            // wire failure — nothing was sent and nothing is held.
            if (commitFailure instanceof TransactionSettledError)
            {
                throw commitFailure;
            }

            // The terminal link's re-check refused the COMMIT: a
            // statement queued ahead of it aborted the session after
            // the synchronous guard, and ROLLBACK went in COMMIT's
            // place (the session already holds the honest outcome).
            // Same rules as the synchronous refusal above: listeners
            // and hooks follow the rollback, and the callback path
            // throws a retryable cause as ITSELF so a swallowed
            // deadlock retries. The manual path is past refusing-
            // without-settling — the transaction IS rolled back — so
            // its caller hears the aborted error, and a later
            // `rollback()` is told the outcome honestly.
            if (commitFailure instanceof TransactionAbortedError)
            {
                session.runAllRollbackListeners();
                await session.pool.release(session.pooledConnection);
                this.logSettled(session, "rolled back", attemptContext);

                const queuedAbortCause = commitFailure.cause;

                if (this.discardsHooksForRetry(attemptContext, queuedAbortCause) === false)
                {
                    await this.runAfterRollbackHooks(session.drainAfterRollbackHooks());
                }

                if (source === "callback" && TransactionSettler.isRetryableFailure(queuedAbortCause))
                {
                    throw queuedAbortCause;
                }

                throw commitFailure;
            }

            if (commitFailure instanceof ConnectionLostError && session.wasTerminalStatementSent)
            {
                session.dropRollbackListeners();
                await session.pool.release(session.pooledConnection);
                log().channel("Database").warn(
                    `COMMIT on '${this.connectionName}' was interrupted by connection loss — the outcome is ` +
                    `UNKNOWN: the server may or may not have made the transaction durable; the acknowledgement ` +
                    `is what was lost. Neither afterCommit nor afterRollback hooks run.`,
                    {
                        connection: this.connectionName,
                        statementCount: session.statementTotal,
                        durationMs: Math.round(performance.now() - session.startedAtMonotonicMs),
                    }
                );

                throw commitFailure;
            }

            // Every other COMMIT failure ends rolled back: the server
            // answered the COMMIT by rolling the transaction back, or
            // the COMMIT was never sent because the connection was
            // already gone, taking the transaction with it.
            session.runAllRollbackListeners();
            await session.pool.release(session.pooledConnection);
            this.logSettled(session, "rolled back", attemptContext);

            if (this.discardsHooksForRetry(attemptContext, commitFailure) === false)
            {
                await this.runAfterRollbackHooks(session.drainAfterRollbackHooks());
            }

            throw commitFailure;
        }

        session.dropRollbackListeners();
        await session.pool.release(session.pooledConnection);
        this.logSettled(session, "committed", attemptContext);
        await this.runAfterCommitHooks(session.drainAfterCommitHooks(), session.afterCommitHookFailureMode);
    }

    /**
     * Settle as rolled back. `rollbackCause` is the error that forced
     * the rollback (the callback's throw, a swallowed abort's cause,
     * a failed post-BEGIN arming step) — or `null` when the rollback
     * IS the caller's own request (a manual `rollback()`).
     *
     * The distinction decides who owns a terminal-statement wire
     * failure: with a cause, the cause is the caller's error and the
     * wire failure is warned only; with none, the wire failure is
     * rethrown — it is the only error the caller can hear.
     */
    public async settleRollback(
        session: TransactionSession,
        attemptContext: AttemptContext,
        rollbackCause: unknown
    ): Promise<void>
    {
        if (session.isSettled)
        {
            throw new TransactionSettledError(this.connectionName, session.settledOutcome ?? "rolled back");
        }

        // Skip the terminal statement only when THIS session is doomed:
        // its own connection-class abort, or a driver-announced death.
        // A connection loss that merely passed through the callback from
        // ANOTHER connection leaves this session healthy — it gets a
        // real ROLLBACK, never a warm in-transaction release.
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
            if (rollbackFailure instanceof TransactionSettledError)
            {
                throw rollbackFailure;
            }

            // The transaction still ended rolled back — the session
            // marked the corpse dead and the server rolls back with it —
            // so the undo and the compensation hooks keep their claim
            // to run.
            session.runAllRollbackListeners();
            await session.pool.release(session.pooledConnection);
            log().channel("Database").warn(
                `ROLLBACK on '${this.connectionName}' failed — the connection is evicted rather than ` +
                `returned possibly-in-transaction${rollbackCause === null ? "" : "; the original error still propagates"}.`,
                {
                    connection: this.connectionName,
                    error: rollbackFailure instanceof Error ? rollbackFailure.message : String(rollbackFailure),
                }
            );
            this.logSettled(session, "rolled back", attemptContext);

            if (this.discardsHooksForRetry(attemptContext, rollbackCause) === false)
            {
                await this.runAfterRollbackHooks(session.drainAfterRollbackHooks());
            }

            if (rollbackCause === null)
            {
                throw rollbackFailure;
            }

            return;
        }

        session.runAllRollbackListeners();
        await session.pool.release(session.pooledConnection);
        this.logSettled(session, "rolled back", attemptContext);

        if (this.discardsHooksForRetry(attemptContext, rollbackCause) === false)
        {
            await this.runAfterRollbackHooks(session.drainAfterRollbackHooks());
        }
    }

    /**
     * A retried attempt's hooks are discarded with its rollback: only
     * the surviving attempt's registrations may ever run, so hooks
     * never fire twice across attempts. Hooks only — the attempt's
     * rollback listeners always run, because the retry must start from
     * in-memory state that matches the database.
     */
    private discardsHooksForRetry(attemptContext: AttemptContext, failure: unknown): boolean
    {
        return attemptContext.willRetryOnClass40 && TransactionSettler.isRetryableFailure(failure);
    }

    private async runAfterCommitHooks(
        hooks: readonly TransactionHook[],
        failureMode: AfterCommitHookFailureMode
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
                    throw new AfterCommitHookError(this.connectionName, hookIndex + 1, { cause: hookFailure });
                }

                log().channel("Database").error(
                    `An afterCommit hook (position ${hookIndex + 1}) on '${this.connectionName}' failed — the ` +
                    `commit stood; remaining hooks continue (afterCommitHookFailure: "log").`,
                    {
                        connection: this.connectionName,
                        hookPosition: hookIndex + 1,
                        error: hookFailure instanceof Error ? hookFailure.message : String(hookFailure),
                    }
                );
            }
        }
    }

    private async runAfterRollbackHooks(hooks: readonly TransactionHook[]): Promise<void>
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
                    `An afterRollback hook (position ${hookIndex + 1}) on '${this.connectionName}' failed — the ` +
                    `transaction's own outcome is unchanged.`,
                    {
                        connection: this.connectionName,
                        hookPosition: hookIndex + 1,
                        error: hookFailure instanceof Error ? hookFailure.message : String(hookFailure),
                    }
                );
            }
        }
    }

    /**
     * The settle line, plus the slow-transaction warning when the
     * span crosses `database.logging.slowTransactionMs` — span,
     * counts, and sides only, never statement text. Always emitted
     * BEFORE the hooks run, so the span measures begin-to-settlement
     * (the pool-holding window), never hook execution.
     */
    private logSettled(
        session: TransactionSession,
        outcome: "committed" | "rolled back",
        attemptContext: AttemptContext
    ): void
    {
        const spanMs = Math.round(performance.now() - session.startedAtMonotonicMs);

        log().channel("Database").debug(
            `Transaction ${outcome} on '${this.connectionName}' (${session.side}) — ` +
            `${session.statementTotal} statement(s), ${spanMs}ms.`,
            {
                connection: this.connectionName,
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
            `Slow transaction on '${this.connectionName}' (${session.side}): ${spanMs}ms ` +
            `(threshold ${this.slowTransactionThresholdMs}ms).`,
            {
                connection: this.connectionName,
                side: session.side,
                durationMs: spanMs,
                statementCount: session.statementTotal,
                retryCount: attemptContext.retryCount,
            }
        );
    }
}
