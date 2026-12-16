import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * A reserved job row holds values outside their domains, which only someone
 * editing the row could have done, so it cannot run. The worker fails it
 * straight to `failed_jobs` with this as its error, rather than counting an
 * attempt, since no deploy can fix a bad column. `problem` names the columns,
 * never their values.
 */
export class InvalidJobRowError extends QueueError
{
    public static override readonly displayName: string = "InvalidJobRowError";

    public override readonly code = "queue-invalid-job-row" as const;

    public readonly connectionName: string;
    public readonly jobId: string;
    public readonly problem: string;

    public constructor(connectionName: string, jobId: string, problem: string, options?: { cause?: unknown })
    {
        super(`Job '${jobId}' on queue connection '${connectionName}' cannot run. ${problem}`, options);
        this.name = "InvalidJobRowError";
        this.connectionName = connectionName;
        this.jobId = jobId;
        this.problem = problem;
    }
}
