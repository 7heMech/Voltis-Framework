/**
 * Why a call to the Auth module was refused because of a database
 * transaction around it:
 *
 * - `InsideTransaction`: a transaction is open around the call, and the
 *   call may run inside none.
 * - `TransactionCannotTakeWrite`: the call's write may join a
 *   transaction, but not this one: it is on another connection than the
 *   users table's, more than one is open, it is read-only, or it has a
 *   stream open.
 * - `ManualHandleOpen`: a `beginTransaction()` handle is open in the
 *   request. A handle is not ambient, so nothing can tell whether the
 *   call is part of its transaction.
 * - `LeftRunningBySettledTransaction`: the call was made by work a
 *   transaction started and did not await, after that transaction had
 *   settled.
 * - `DirectMailInsideTransaction`: the call sends an email, a
 *   transaction is open around it, and `auth.mail.queued` is `false`,
 *   so the email would be sent inside the transaction, where a rollback
 *   could not take it back.
 */
export const AuthTransactionRefusal = {
    InsideTransaction: "inside-transaction",
    TransactionCannotTakeWrite: "transaction-cannot-take-write",
    ManualHandleOpen: "manual-handle-open",
    LeftRunningBySettledTransaction: "left-running-by-settled-transaction",
    DirectMailInsideTransaction: "direct-mail-inside-transaction",
} as const;

export type AuthTransactionRefusal = typeof AuthTransactionRefusal[keyof typeof AuthTransactionRefusal];
