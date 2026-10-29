/**
 * What reached a transaction after it settled — the `work` a
 * `TransactionSettledError` names:
 *
 * - `handle use`: work through the transaction's handle or its session
 *   — a statement, a stream, a savepoint scope, a hook or a listener,
 *   or a second `commit()` or `rollback()` of a manual handle.
 * - `unit-of-work change`: a staging, `unstage()`, `discard()`,
 *   `afterCommit()` or a `commit()` from work the transaction started
 *   and did not await, which would belong to the transaction.
 */
export type TransactionSettledWork = "handle use" | "unit-of-work change";
