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

    /**
     * When the job failed, or `null` when the row holds a time no date can
     * hold (one that is not finite, or past the date range), which only
     * someone editing the row could have written.
     */
    readonly failedAt: Instant | null;
};

/**
 * The failed jobs one read lists, newest first, and whether older ones
 * were left out because the read reached its limit.
 */
export type FailedJobList = {
    readonly jobs: readonly FailedJobRow[];
    readonly hasMore: boolean;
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
