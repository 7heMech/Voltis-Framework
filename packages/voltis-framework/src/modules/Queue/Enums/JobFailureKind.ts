/**
 * How a job in `failed_jobs` came to fail:
 *
 * - `Failed`: it failed, and will not run again unless someone retries it.
 *   Either an error ended its last attempt or a handler failed it, and the
 *   record holds that error; or it was a `runOnce` job that never started,
 *   because it was reclaimed from lost workers too many times.
 * - `OutcomeUnknown`: its worker was lost after it may have started, so it
 *   may have done its work. It will not run again unless someone retries it.
 */
export const JobFailureKind = {
    Failed: "failed",
    OutcomeUnknown: "outcome-unknown",
} as const;

export type JobFailureKind = typeof JobFailureKind[keyof typeof JobFailureKind];
