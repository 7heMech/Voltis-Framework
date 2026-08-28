/**
 * One `afterCommit` / `afterRollback` hook. Hooks run after the
 * transaction's connection is back in the pool, sequentially in
 * registration order, and are awaited — async hooks are first-class.
 */
export type TransactionHook = () => void | Promise<void>;
