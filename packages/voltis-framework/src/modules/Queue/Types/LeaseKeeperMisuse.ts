/**
 * What the lease keeper's thread was doing when it refused to keep a lease
 * or enforce a deadline: not started yet, still starting, failed to start,
 * or closed, as it is once its worker stops (a thread watching the exit
 * has been closed too).
 */
export type LeaseKeeperIdleThreadState = "not-started" | "starting" | "start-failed" | "closed";

/**
 * What the queue worker asked of its lease keeper that the keeper refused,
 * with what the message needs to name it:
 *
 * - `thread-started-twice`: the lease thread was started a second time,
 *   while it was starting or after it had started.
 * - `thread-start-after-failure`: the lease thread was started again after
 *   its first start had failed, for the reason `startFailure` gives.
 * - `thread-start-after-close`: the lease thread was started after the
 *   keeper had been closed, with no thread started before it.
 * - `second-lease`: a lease was to be kept while another job's lease
 *   still was.
 * - `thread-not-running`: a lease was to be kept, or a deadline enforced,
 *   while the lease thread was not running: `request` says which.
 * - `deadline-while-lease-kept`: a deadline of its own was to be armed,
 *   for the wait after a job settled, while a job's lease was still kept.
 */
export type LeaseKeeperMisuse =
    | { readonly reason: "thread-started-twice" }
    | { readonly reason: "thread-start-after-failure"; readonly startFailure: string }
    | { readonly reason: "thread-start-after-close" }
    | {
        readonly reason: "second-lease";
        readonly keptJobId: string;
        readonly requestedJobName: string;
        readonly requestedJobId: string;
    }
    | {
        readonly reason: "thread-not-running";
        readonly threadState: LeaseKeeperIdleThreadState;
        readonly request: "keep-lease" | "enforce-deadline";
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
