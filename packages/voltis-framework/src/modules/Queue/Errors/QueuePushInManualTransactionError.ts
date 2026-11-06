import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when a job is queued while a `beginTransaction()` handle is open
 * anywhere in the request. A job exists only if every transaction around the
 * call stands, and a handle is not ambient, so nothing can tell whether the
 * calling code is part of it. A job running at once could also block on the
 * handle's locks, with nothing able to detect it.
 */
export class QueuePushInManualTransactionError extends QueueError
{
    public static override readonly displayName: string = "QueuePushInManualTransactionError";

    public override readonly code = "queue-push-in-manual-transaction" as const;

    public readonly jobName: string;

    public constructor(jobName: string, options?: { cause?: unknown })
    {
        super(
            `Job '${jobName}' cannot be queued while a beginTransaction() handle is open in the request: nothing ` +
            "can tell whether the job should stand or fall with it. Settle the handle first, or use " +
            "db().transaction(...), whose jobs stand or fall with it.",
            options
        );
        this.name = "QueuePushInManualTransactionError";
        this.jobName = jobName;
    }
}
