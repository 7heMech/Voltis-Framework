import { JobError } from "@voltis/modules/Job/Errors/JobError";

/**
 * The failure a job's `failed()` hook receives when its last attempt was
 * lost with its worker: the worker crashed or was killed, its lease
 * lapsed, and another worker found no attempts left to give.
 */
export class JobWorkerLostError extends JobError
{
    public static override readonly displayName: string = "JobWorkerLostError";

    public override readonly code = "job-worker-lost" as const;

    public readonly jobName: string;

    public constructor(jobName: string)
    {
        super(`The worker running the last attempt of job '${jobName}' was lost before the attempt finished.`);
        this.name = "JobWorkerLostError";
        this.jobName = jobName;
    }
}
