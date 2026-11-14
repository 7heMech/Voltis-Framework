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

/** How many failed jobs have a class an operator names `name` (see `QualifiedJobName`). */
export type FailedJobNameCount = {
    readonly name: string;
    readonly failedJobs: number;
};

/**
 * What a retry of one class's failed jobs did.
 *
 * - `found`: failed jobs of the class were there. `retried` went back to
 *   wait for a worker, and `skippedRunOnce` stayed, as in `JobRetryReport`.
 * - `not-found`: no failed job has the class, so nothing was retried.
 *   `failedJobNames` is every name that does have failed jobs, in name
 *   order, and `unnameableJobs` how many failed jobs have a class with no
 *   qualified name, which only an id can name.
 */
export type NamedJobRetryReport =
    | {
        readonly outcome: "found";
        readonly retried: number;
        readonly skippedRunOnce: number;
    }
    | {
        readonly outcome: "not-found";
        readonly failedJobNames: readonly FailedJobNameCount[];
        readonly unnameableJobs: number;
    };
