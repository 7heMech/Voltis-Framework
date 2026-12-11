import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";

/**
 * `commit()` had writes to make inside a read-only transaction open on
 * the connection they belong to: one opened with `readOnly: true`, as
 * every transaction on the read side is, or a `transactional()` or a
 * `transaction()` nested inside one, which joins it. The server refuses
 * a read-only transaction's writes to the application's tables, on the
 * primary and a replica alike, so the commit is refused before any SQL
 * is sent, leaving the staged writes and the waiting callbacks as they
 * were. A commit with nothing to write sends no SQL, and is not
 * refused; one beside an open `beginTransaction()` handle on the same
 * connection is refused with `ManualTransactionOpenError` instead.
 */
export class CommitInReadOnlyTransactionError extends DatabaseError
{
    public static override readonly displayName: string = "CommitInReadOnlyTransactionError";

    public override readonly code = "database-commit-in-read-only-transaction" as const;

    /** The connection the transaction is open on, which the writes belong to. */
    public readonly connectionName: string;

    /**
     * The side the transaction was opened on: `read` when the router sent
     * it to the read side or `db().read` pinned it there, otherwise
     * `write`. A connection with no read side runs both on its one pool.
     */
    public readonly side: ConnectionSide;

    public constructor(connectionName: string, side: ConnectionSide, options?: { cause?: unknown })
    {
        super(
            `commit() ran inside a read-only transaction on the ${side} side of connection '${connectionName}', ` +
            `where the server refuses writes to the application's tables, so the commit sent nothing. Stage and ` +
            `commit the writes outside the read-only transaction, or in a read-write transaction (not one opened ` +
            `through db().read).`,
            options
        );
        this.name = "CommitInReadOnlyTransactionError";
        this.connectionName = connectionName;
        this.side = side;
    }
}
