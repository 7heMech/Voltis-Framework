/**
 * What the queue worker asked of its lease keeper that the keeper refused,
 * with what the message needs to name it:
 *
 * - `thread-started-twice`: the lease thread was started a second time.
 * - `second-lease`: a lease was to be kept while another job's lease
 *   still was.
 * - `thread-not-running`: a lease was to be kept before the lease thread
 *   was started, or after it was closed.
 * - `deadline-while-lease-kept`: a deadline of its own was to be armed,
 *   for the wait after a job settled, while a job's lease was still kept.
 */
export type LeaseKeeperMisuse =
    | { readonly reason: "thread-started-twice" }
    | {
        readonly reason: "second-lease";
        readonly keptJobId: string;
        readonly requestedJobName: string;
        readonly requestedJobId: string;
    }
    | {
        readonly reason: "thread-not-running";
        readonly threadState: "not-started" | "closed";
        readonly requestedJobName: string;
        readonly requestedJobId: string;
    }
    | {
        readonly reason: "deadline-while-lease-kept";
        readonly keptJobId: string;
        readonly requestedJobName: string;
        readonly requestedJobId: string;
    };

/** Which refusal a `LeaseKeeperMisuseError` is. */
export type LeaseKeeperMisuseReason = LeaseKeeperMisuse["reason"];
