import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when a job is queued after the Queue module has shut down. Modules'
 * and the app's shutdown hooks run before that and can still queue; anything
 * later comes from work that outlived the shutdown.
 */
export class QueueClosedError extends QueueError
{
    public static override readonly displayName: string = "QueueClosedError";

    public override readonly code = "queue-closed" as const;

    public readonly jobName: string;

    public constructor(jobName: string, options?: { cause?: unknown })
    {
        super(
            `Job '${jobName}' cannot be queued: the application has shut down its queue. Await the work that queues ` +
            "jobs before the application shuts down, or queue them from a module's shutdown() hook.",
            options
        );
        this.name = "QueueClosedError";
        this.jobName = jobName;
    }
}
