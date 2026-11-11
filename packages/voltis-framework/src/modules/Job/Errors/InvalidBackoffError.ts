import { JobError } from "@voltis/modules/Job/Errors/JobError";

/**
 * Thrown when a `Backoff` is given values it cannot honour: a duration
 * with no fixed length, a negative wait, or a ceiling below its start.
 */
export class InvalidBackoffError extends JobError
{
    public static override readonly displayName: string = "InvalidBackoffError";

    public override readonly code = "job-backoff-invalid" as const;

    public constructor(detail: string, options?: { cause?: unknown })
    {
        super(`Invalid backoff: ${detail}`, options);
        this.name = "InvalidBackoffError";
    }
}
