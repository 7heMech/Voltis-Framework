/**
 * How a job in `failed_jobs` came to fail:
 *
 * - `Failed`: it failed for good, and the job or a handler reported why.
 * - `OutcomeUnknown`: its worker was lost after it may have started, so it
 *   may have done its work. It will not run again unless someone retries it.
 */
export const JobFailureKind = {
    Failed: "failed",
    OutcomeUnknown: "outcome-unknown",
} as const;

export type JobFailureKind = typeof JobFailureKind[keyof typeof JobFailureKind];
