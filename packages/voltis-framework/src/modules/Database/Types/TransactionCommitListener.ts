/**
 * How a transaction's COMMIT ended: acknowledged by the server, or sent
 * and lost with the connection, so the outcome is unknown. Either way
 * the transaction is over, and work left inside it goes nowhere.
 */
export type TransactionCommitOutcome = "committed" | "commit-lost";

/**
 * One commit listener: internal to the framework, run once the
 * transaction's COMMIT is sent, whether it was acknowledged or lost,
 * so in-memory state built on work inside the transaction can be
 * settled with it. Synchronous, like a rollback listener: the return
 * type is `undefined` rather than `void`, so an async function, whose
 * promise nothing would await, is refused at compile time.
 */
export type TransactionCommitListener = (outcome: TransactionCommitOutcome) => undefined;
