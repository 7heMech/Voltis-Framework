import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * A queue worker's lease thread did not start, so the worker takes no job:
 * without the thread, a job that blocks its process could lose its lease to
 * another worker while it still runs. `reason` says what went wrong.
 */
export class LeaseThreadStartError extends QueueError
{
    public static override readonly displayName: string = "LeaseThreadStartError";

    public override readonly code = "queue-lease-thread-start-failed" as const;

    public readonly connectionName: string;
    public readonly reason: string;

    public constructor(connectionName: string, reason: string, options?: { cause?: unknown })
    {
        super(
            `The worker for queue connection '${connectionName}' could not start the thread that keeps its ` +
            `jobs' leases, so it takes no job: ${reason}`,
            options
        );
        this.name = "LeaseThreadStartError";
        this.connectionName = connectionName;
        this.reason = reason;
    }
}
