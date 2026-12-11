import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * A commit or repository upsert was called while a `beginTransaction()`
 * handle is open on its connection in this request. The unit of work
 * cannot tell whether its writes belong inside that transaction, so it
 * refuses rather than guess.
 */
export class ManualTransactionOpenError extends DatabaseError
{
    public static override readonly displayName: string = "ManualTransactionOpenError";

    public override readonly code = "database-manual-transaction-open" as const;
    public readonly connectionName: string;

    public constructor(connectionName: string, options?: { cause?: unknown })
    {
        super(
            `An ORM write was requested while a beginTransaction() handle is open on connection '${connectionName}' in ` +
            `this request: the unit of work cannot tell whether its writes belong inside that transaction. Settle ` +
            `the handle first, or write through transactional(), which the unit of work joins.`,
            options
        );
        this.name = "ManualTransactionOpenError";
        this.connectionName = connectionName;
    }
}
