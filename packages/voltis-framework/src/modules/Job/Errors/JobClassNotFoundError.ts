import { JobError } from "@voltis/modules/Job/Errors/JobError";

/**
 * Thrown when a queued job names a class this process does not know: it
 * moved or was renamed after the job was queued, or a worker still on
 * older code picked up a job only newer code knows, which is why it counts
 * as an ordinary failed attempt and retries.
 */
export class JobClassNotFoundError extends JobError
{
    public static override readonly displayName: string = "JobClassNotFoundError";

    public override readonly code = "job-class-not-found" as const;

    public readonly classKey: string;

    public constructor(classKey: string, options?: { cause?: unknown })
    {
        super(
            `No job class is known for '${classKey}'. The class may have moved or been renamed since the job was ` +
            "queued, or this worker may be running older code than the process that queued it.",
            options
        );
        this.name = "JobClassNotFoundError";
        this.classKey = classKey;
    }
}
