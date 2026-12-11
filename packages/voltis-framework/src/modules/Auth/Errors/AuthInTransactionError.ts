import { AuthTransactionRefusal } from "#voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown when a call to the Auth module is made where a database
 * transaction could undo, or outlive, what the call does.
 *
 * A call that changes the request's session is refused inside any
 * transaction: the session is saved when the response is sent, whether
 * or not the transaction commits, so a session could be saved for a
 * user whose row was then rolled back. `Auth.createUser()` and
 * `Auth.deleteUser()` may join the one read-write transaction open on
 * the users table's connection, and are refused inside any other. A
 * call that sends an email is refused inside any transaction while
 * `auth.mail.queued` is `false`, since a sent email cannot be taken
 * back.
 *
 * The refusal is decided before anything is read or changed, and before
 * any address is looked up, so it never says whether an address has an
 * account.
 */
export class AuthInTransactionError extends AuthError
{
    public static override readonly displayName: string = "AuthInTransactionError";

    public override readonly code = "auth-in-transaction" as const;

    /** The call that was refused, such as `context.auth.authenticate()`. */
    public readonly call: string;

    public readonly refusal: AuthTransactionRefusal;

    public constructor(call: string, refusal: AuthTransactionRefusal, options?: { cause?: unknown })
    {
        super(AuthInTransactionError.messageFor(call, refusal), options);
        this.name = "AuthInTransactionError";
        this.call = call;
        this.refusal = refusal;
    }

    private static messageFor(call: string, refusal: AuthTransactionRefusal): string
    {
        switch (refusal)
        {
            case AuthTransactionRefusal.InsideTransaction:
                return `${call} was called inside a database transaction, which it cannot be. What it does is not undone by a ` +
                    "rollback: a session is saved when the response is sent, and sessions that were signed out stay signed " +
                    "out, whether or not the transaction commits. Make the call once the transaction has returned, and not " +
                    "from an afterCommit() callback queued inside it.";
            case AuthTransactionRefusal.TransactionCannotTakeWrite:
                return `${call} was called inside a database transaction its write cannot join: one on another connection ` +
                    "than the users table's, more than one open transaction, a read-only one, or one with a stream open. " +
                    "The write could neither stand or fall with that transaction nor safely stand outside it. Make the call " +
                    "inside one read-write transaction on the users table's connection, or once the transaction has returned.";
            case AuthTransactionRefusal.ManualHandleOpen:
                return `${call} was called while a beginTransaction() handle is open in this request. A handle is not ` +
                    "ambient, so nothing can tell whether the call is part of its transaction. Commit or roll back the " +
                    "handle first.";
            case AuthTransactionRefusal.LeftRunningBySettledTransaction:
                return `${call} was called by work a database transaction started and did not await, after that transaction ` +
                    "had settled. Await everything a transaction's work starts before the work returns.";
            case AuthTransactionRefusal.DirectMailInsideTransaction:
                return `${call} was called inside a database transaction while auth.mail.queued is false, so its email ` +
                    "would be sent inside the transaction, and a rollback cannot take a sent email back. Make the call " +
                    "once the transaction has returned, or set auth.mail.queued to true: a queued email waits for the " +
                    "COMMIT, and a rollback drops it.";
            default:
                return AuthInTransactionError.unknownRefusal(refusal);
        }
    }

    private static unknownRefusal(refusal: never): never
    {
        throw new Error(`unknown auth transaction refusal '${String(refusal)}'`);
    }
}
