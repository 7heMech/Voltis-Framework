import { JobError } from "#voltis/modules/Job/Errors/JobError";
import type { WorkerLossReason } from "#voltis/modules/Job/Types/WorkerLossReason";

/**
 * The failure a job's `failed()` hook receives when the worker running it
 * was lost, or stopped before the job finished, and the job will not run
 * again: the worker crashed or was killed and its lease lapsed, or its drain
 * ran out of time. `reason` says why, and the message says whether the job
 * may already have done its work.
 */
export class JobWorkerLostError extends JobError
{
    public static override readonly displayName: string = "JobWorkerLostError";

    public override readonly code = "job-worker-lost" as const;

    public readonly jobName: string;

    public readonly reason: WorkerLossReason;

    public constructor(jobName: string, reason: WorkerLossReason, options?: { cause?: unknown })
    {
        super(JobWorkerLostError.messageFor(jobName, reason), options);
        this.name = "JobWorkerLostError";
        this.jobName = jobName;
        this.reason = reason;
    }

    private static messageFor(jobName: string, reason: WorkerLossReason): string
    {
        switch (reason)
        {
            case "attempts-used":
                return `The worker running the last attempt of job '${jobName}' was lost before the attempt ` +
                    "finished, so the job may have done its work. It has no attempts left.";
            case "lease-lost":
                return `The worker running job '${jobName}' was lost or stopped before the attempt finished, so ` +
                    "the job may have done its work. It declares LeaseLost.Fail, so it does not run again.";
            case "run-once-started":
                return `The worker running job '${jobName}' was lost or stopped after the job started, so the job ` +
                    "may have done its work. It runs once, so it does not run again.";
            case "run-once-reclaims-used":
                return `Job '${jobName}' runs once, and every worker that took it was lost before it ` +
                    "started, so it never ran. It is left for someone to retry.";
        }
    }
}
