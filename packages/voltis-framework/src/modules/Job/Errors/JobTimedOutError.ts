import { JobError } from "@voltis/modules/Job/Errors/JobError";

/**
 * The failure a job's attempt ends with when it passes its timeout. It
 * goes through the job's exception chain like a thrown error. The job's
 * own code is told through `context.signal`, and its scope has ended, so
 * any ORM work it attempts afterwards is refused.
 */
export class JobTimedOutError extends JobError
{
    public static override readonly displayName: string = "JobTimedOutError";

    public override readonly code = "job-timed-out" as const;

    public readonly jobName: string;

    public readonly timeoutMs: number;

    public constructor(jobName: string, timeoutMs: number, options?: { cause?: unknown })
    {
        super(`Job '${jobName}' passed its timeout of ${timeoutMs}ms.`, options);
        this.name = "JobTimedOutError";
        this.jobName = jobName;
        this.timeoutMs = timeoutMs;
    }
}
