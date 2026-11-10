import type { Instant } from "@voltis/modules/DateTime/Instant";

/** A job that will not run again unless someone retries it. */
export type FailedJobRow = {
    readonly id: string;
    readonly queue: string;

    /** What the row runs: `framework` marks one of the framework's own jobs. */
    readonly kind: string;

    readonly job: string;
    readonly attempts: number;
    readonly runOnce: boolean;

    /** One of `JobFailureKind`'s values, read back from a row. */
    readonly failureKind: string;

    readonly errorClass: string;
    readonly errorMessage: string;
    readonly failedAt: Instant;
};

/**
 * What a retry did:
 *
 * - `retried`: how many jobs went back to wait for a worker.
 * - `skippedRunOnce`: how many `runOnce` jobs stayed where they are, because
 *   putting one back could run its work twice, and the retry was not forced.
 * - `notFound`: ids named that hold no failed job.
 */
export type JobRetryReport = {
    readonly retried: number;
    readonly skippedRunOnce: number;
    readonly notFound: readonly string[];
};
