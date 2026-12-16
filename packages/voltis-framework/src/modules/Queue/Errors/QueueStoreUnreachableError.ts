import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * `queue:work --check` could not reach the store a queue connection keeps
 * its jobs in, such as a database that is down or a connection setting
 * that is wrong, so it could not check the connection's tables. A worker
 * started then would not fail as the check does: it waits for the store,
 * taking no jobs, which is why the check fails at once instead. `reason`
 * is the message of the failure that stopped it, which is its `cause`.
 */
export class QueueStoreUnreachableError extends QueueError
{
    public static override readonly displayName: string = "QueueStoreUnreachableError";

    public override readonly code = "queue-store-unreachable" as const;

    public readonly connectionName: string;

    /** The database connection the queue connection keeps its jobs on, or `null` for a store that has none. */
    public readonly storeConnectionName: string | null;

    public readonly reason: string;

    public constructor(
        connectionName: string,
        storeConnectionName: string | null,
        reason: string,
        options?: { cause?: unknown }
    )
    {
        const store = storeConnectionName === null
            ? "its store"
            : `database connection '${storeConnectionName}', where it keeps its jobs`;

        super(
            `The check of queue connection '${connectionName}' could not reach ${store}, so it could not check ` +
            `the connection's tables: ${reason} A worker started on this ` +
            "connection now would not fail: it would take no jobs, and keep trying to reach the store, logging " +
            "each failed try, until it can. Check that the database is running and reachable from this host, and " +
            "that its settings in config/database.ts are correct.",
            options
        );
        this.name = "QueueStoreUnreachableError";
        this.connectionName = connectionName;
        this.storeConnectionName = storeConnectionName;
        this.reason = reason;
    }
}
