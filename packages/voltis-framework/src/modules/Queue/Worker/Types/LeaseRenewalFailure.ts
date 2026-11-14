/**
 * A renewal of the lease being kept that could not reach the database,
 * as the lease thread reports it, or the main thread once that thread has
 * died:
 *
 * - `consecutiveFailures`: how many renewals of this lease have failed in
 *   a row, this one included.
 * - `leaseRemainingMs`: about how long the lease has left, measured from
 *   when it was last extended (when keeping it began, or by the last
 *   renewal that went through); `0` once that time may have passed, so
 *   another worker may already be able to reclaim the job; or `null` when
 *   it is not known, as once the lease thread has died, until a renewal
 *   from the main thread goes through.
 */
export type LeaseRenewalFailure = {
    readonly jobId: string;
    readonly jobName: string;
    readonly reason: string;
    readonly consecutiveFailures: number;
    readonly leaseRemainingMs: number | null;
};
