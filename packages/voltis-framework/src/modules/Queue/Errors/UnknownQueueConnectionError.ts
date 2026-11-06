import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when a job names a queue connection `queue.connections` does not
 * declare. The message lists the configured names, so a typo is visible at
 * the failure site.
 */
export class UnknownQueueConnectionError extends QueueError
{
    public static override readonly displayName: string = "UnknownQueueConnectionError";

    public override readonly code = "queue-unknown-connection" as const;

    public readonly connectionName: string;

    public readonly configuredConnectionNames: readonly string[];

    public constructor(connectionName: string, configuredConnectionNames: readonly string[], options?: { cause?: unknown })
    {
        super(
            `No queue connection named '${connectionName}' is configured. ` +
            `Configured connections: ${configuredConnectionNames.join(", ")}.`,
            options
        );
        this.name = "UnknownQueueConnectionError";
        this.connectionName = connectionName;
        this.configuredConnectionNames = configuredConnectionNames;
    }
}
