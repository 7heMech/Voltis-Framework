import type { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import type { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";

/**
 * Options for one callback transaction —
 * `db().transaction(work, options)` / `DB.transaction(work, options)`.
 *
 * Every option is validated loudly before a socket is touched
 * (`TransactionOptionsInvalidError` naming the offender); with no
 * options the transaction begins as a single bare `BEGIN` and the
 * session defaults apply. The mode options travel as `BEGIN` keywords;
 * the timeout options apply with `SET LOCAL` semantics, so every
 * setting reverts at transaction end and a pooled session is returned
 * exactly as it was borrowed.
 *
 * A nested `transaction()` call on the same connection joins the
 * active transaction as a savepoint scope — its options must then be
 * absent or equal to the outer transaction's resolved options, except
 * `retries`, which is refused outright on a nested scope (retry
 * policy belongs to the transaction owner; see `retries`).
 */
export type TransactionOptions = {
    /**
     * The isolation level for `BEGIN ISOLATION LEVEL …`. Omitted, no
     * level travels — the session default (READ COMMITTED) applies.
     */
    readonly isolation?: IsolationLevel;

    /**
     * `BEGIN READ ONLY` — the SERVER enforces it: a statement inside
     * that writes to any table but a temporary one fails with SQLSTATE
     * 25006, and on a replica a temporary one fails too. The unit of
     * work refuses a `commit()` whose writes would go into one before it
     * sends any (`CommitInReadOnlyTransactionError`). On an unpinned
     * connection a read-only transaction is read-natured and routes
     * accordingly; a read-pinned `transaction()`
     * (`db().read.transaction(...)`) REQUIRES `readOnly: true`, because
     * a write-mode transaction on a replica is a lie.
     */
    readonly readOnly?: boolean;

    /**
     * `BEGIN … DEFERRABLE` — legal only with
     * `isolation: IsolationLevel.Serializable` and `readOnly: true`,
     * the one combination Postgres gives it meaning: the transaction
     * waits for a conflict-free snapshot, then runs with zero
     * serialisation-failure risk and zero SSI bookkeeping cost. Any
     * other combination is refused rather than silently ignored.
     */
    readonly deferrable?: boolean;

    /**
     * How many times a class-40 failure (`DeadlockDetectedError`,
     * `SerializationFailureError`) re-runs the WHOLE transaction from
     * a fresh `BEGIN` before the final error propagates. Non-negative
     * safe integer; `0` retries nothing. Omitted, the
     * `database.transactions.defaultRetries` setting applies.
     * Outermost only: an explicit `retries` on a call that joins an
     * existing transaction as a savepoint scope is refused — a
     * savepoint cannot re-run its transaction.
     */
    readonly retries?: number;

    /**
     * Transaction-scoped `statement_timeout` in milliseconds —
     * applied with `SET LOCAL` semantics, overriding any session
     * value for this transaction only. Integer in
     * `0 … 2_147_483_647` (the engine's timeout settings are 32-bit);
     * `0` keeps its Postgres meaning: the timeout disabled for this
     * transaction.
     */
    readonly statementTimeoutMs?: number;

    /**
     * Transaction-scoped `lock_timeout` in milliseconds — never wait
     * on a lock beyond this. Integer in `0 … 2_147_483_647`; `0`
     * keeps its Postgres meaning: disabled for this transaction.
     */
    readonly lockTimeoutMs?: number;

    /**
     * Transaction-scoped `idle_in_transaction_session_timeout` in
     * milliseconds — the server terminates the session (FATAL 25P03)
     * if the transaction sits idle this long, which is also the deep
     * safety net for a leaked manual handle. Integer in
     * `0 … 2_147_483_647`; `0` keeps its Postgres meaning: disabled
     * for this transaction.
     */
    readonly idleInTransactionTimeoutMs?: number;

    /**
     * Per-call override of
     * `database.transactions.afterCommitHookFailure` — what happens
     * when an `afterCommit` hook fails after the commit already
     * stood. Omitted, the configured setting (default `"log"`)
     * applies.
     */
    readonly afterCommitHookFailure?: AfterCommitHookFailureMode;
};

/**
 * Options for a manual transaction — `db().beginTransaction(options)`.
 * The same set as {@link TransactionOptions} minus `retries`: retry
 * re-runs a callback from a fresh `BEGIN`, and a manual span has no
 * callback to re-run — its statements live in the caller's own
 * control flow.
 */
export type ManualTransactionOptions = Omit<TransactionOptions, "retries">;
