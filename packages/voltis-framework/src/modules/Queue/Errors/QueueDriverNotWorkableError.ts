import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * A connection was asked for what only a connection whose jobs wait for a
 * worker has: a worker, tables or a job history.
 */
export class QueueDriverNotWorkableError extends QueueError
{
    public static override readonly displayName: string = "QueueDriverNotWorkableError";

    public override readonly code = "queue-driver-not-workable" as const;

    public readonly connectionName: string;
    public readonly workableConnections: readonly string[];

    public constructor(connectionName: string, workableConnections: readonly string[], options?: { cause?: unknown })
    {
        const usableConnections = workableConnections.length === 0
            ? "None is configured in config/queue.ts."
            : `Use one of: ${workableConnections.join(", ")}, by setting QUEUE_CONNECTION or passing --connection.`;

        super(
            `Queue connection '${connectionName}' runs its jobs inside the process that queues them, so it has no ` +
            `worker, tables or job history. ${usableConnections}`,
            options
        );
        this.name = "QueueDriverNotWorkableError";
        this.connectionName = connectionName;
        this.workableConnections = workableConnections;
    }
}
