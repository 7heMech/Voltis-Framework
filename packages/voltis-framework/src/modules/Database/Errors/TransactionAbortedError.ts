import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A transaction handle was used again after an earlier statement
 * failure aborted the transaction. Postgres refuses every further
 * statement in an aborted transaction (SQLSTATE 25P02
 * `in_failed_sql_transaction`) until rollback; the managed path
 * surfaces that state client-side — the raw 25P02 never reaches
 * userland — with the ORIGINAL failure attached as `cause`, because
 * the 25P02 noise would otherwise bury what actually went wrong.
 *
 * Thrown by the handle, never translated from the server.
 */
export class TransactionAbortedError extends DatabaseError
{
    public static override readonly displayName: string = "TransactionAbortedError";

    public override readonly code = "database-transaction-aborted" as const;
    public readonly connectionName: string;

    public constructor(connectionName: string, options?: { cause?: unknown })
    {
        super(
            `The transaction on connection '${connectionName}' is aborted — an earlier statement failed ` +
            `(attached as cause), and no further statements can run until it rolls back. Let the failure ` +
            `propagate out of the callback (the transaction rolls back automatically), or wrap fallible ` +
            `steps in trx.savepoint(...) so a failure rolls back to the savepoint and the transaction ` +
            `carries on.`,
            options
        );
        this.name = "TransactionAbortedError";
        this.connectionName = connectionName;
    }
}
