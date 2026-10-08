/**
 * One rollback listener: undoes in-memory state built on work inside
 * a transaction, run if that work is rolled back. Listeners are
 * synchronous, so the state is undone before the rollback's error
 * reaches anyone. The return type is `undefined` rather than `void`
 * for that reason: an async function returns a promise the journal
 * would never await, and `undefined` refuses it at compile time.
 */
export type TransactionRollbackListener = () => undefined;
