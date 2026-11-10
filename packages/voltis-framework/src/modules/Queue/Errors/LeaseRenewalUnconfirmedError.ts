import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * A lease renewal ran, but the database reported no count of the rows it
 * changed, so whether the lease was renewed is not known. The lease thread
 * treats it as a failed renewal and tries again at the next one, rather
 * than reading the missing count as a lost lease, which would stop a job
 * that may still hold it.
 */
export class LeaseRenewalUnconfirmedError extends QueueError
{
    public static override readonly displayName: string = "LeaseRenewalUnconfirmedError";

    public override readonly code = "queue-lease-renewal-unconfirmed" as const;

    public readonly jobId: string;

    public constructor(jobId: string, options?: { cause?: unknown })
    {
        super(
            `The lease on job '${jobId}' was sent for renewal, but the database reported no count of the rows ` +
            "the renewal changed, so whether the lease was renewed is not known.",
            options
        );
        this.name = "LeaseRenewalUnconfirmedError";
        this.jobId = jobId;
    }
}
