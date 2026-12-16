import { SessionError } from "#voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when the session store is written to from inside a database
 * transaction: revoking sessions, or taking a session's lock.
 *
 * A session write always stands on its own. Inside a transaction on the
 * session's own connection it would roll back with the transaction,
 * after its event had already been dispatched. Inside one on another
 * connection it could wait for ever on a row that transaction holds.
 * Run the write after the commit, from `afterCommit()`.
 */
export class SessionInTransactionError extends SessionError
{
    public static override readonly displayName: string = "SessionInTransactionError";

    public override readonly code = "session-in-transaction" as const;

    /** What was attempted, such as `revoke a user's other sessions`. */
    public readonly operation: string;

    /** What the database reported about the transactions around the call. */
    public readonly placement: string;

    public constructor(operation: string, placement: string, options?: { cause?: unknown })
    {
        super(
            `Cannot ${operation} inside a database transaction (the database reports '${placement}'). A session write ` +
            "stands on its own: it never rolls back with a transaction around it. Call it after the commit, " +
            "from afterCommit().",
            options
        );
        this.name = "SessionInTransactionError";
        this.operation = operation;
        this.placement = placement;
    }
}
