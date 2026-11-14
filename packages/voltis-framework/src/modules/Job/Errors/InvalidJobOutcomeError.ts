import { JobError } from "@voltis/modules/Job/Errors/JobError";

/**
 * Thrown when a `JobOutcome` is given a value it cannot honour: a retry
 * wait that is not a `Duration`, has no fixed length, or is negative. A
 * handler's `render()` that throws it has crashed, so the next layer of the
 * job's exception chain decides the outcome, and the crash is logged.
 */
export class InvalidJobOutcomeError extends JobError
{
    public static override readonly displayName: string = "InvalidJobOutcomeError";

    public override readonly code = "job-outcome-invalid" as const;

    public constructor(detail: string, options?: { cause?: unknown })
    {
        super(`Invalid job outcome: ${detail}`, options);
        this.name = "InvalidJobOutcomeError";
    }
}
