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
 * - `tracked read`: the rows of a repository read or an upsert the
 *   transaction started and did not await, back after it began to
 *   settle: they were read inside it, so they show what it changed,
 *   which a rollback undoes.
 * - `queue push`: a job queued by work the transaction started and did
 *   not await: a job exists only if every transaction around the call
 *   stands, and the push came too late to stand or fall with this one.
 * - `after-commit work`: what a framework module does once a write it
 *   made stands, such as dispatching the event for a user it inserted,
 *   held for the COMMIT by work the transaction started and did not
 *   await: the transaction was over before the work could wait for it.
 */
export type TransactionSettledWork = "handle use" | "unit-of-work change" | "tracked read" | "queue push" | "after-commit work";
