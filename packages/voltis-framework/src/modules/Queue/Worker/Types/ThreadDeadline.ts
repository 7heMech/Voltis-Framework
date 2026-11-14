/**
 * What the main thread is doing while a lease thread enforces a deadline,
 * so the line the thread writes before it kills the process says what the
 * main thread did not finish:
 *
 * - `attempt`: the job's attempt, bounded by its timeout.
 * - `failed-hook`: the job's `failed()` hook, bounded by the job's timeout,
 *   or by `JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS` (60 seconds) for a job
 *   with no timeout.
 * - `settlement`: recording the job's outcome in the queue, which the
 *   worker gives up on within one lease.
 * - `drain-wait`: the wait, while the job is still held, for the code of
 *   a `LeaseLost.Fail` job whose attempt a drain stopped, before the
 *   worker decides whether the job goes back on its queue or fails.
 * - `unsettled-work`: the wait for a job's code that kept running after
 *   its attempt ended, by a timeout or a drain, once the job has settled.
 */
export type DeadlinePhase = "attempt" | "failed-hook" | "settlement" | "drain-wait" | "unsettled-work";

/**
 * A deadline the worker's main thread must meet, measured from when the
 * lease thread receives it. Past `inMs` plus the thread's grace period, the
 * main thread is taken to be blocked, and the process is killed.
 */
export type ThreadDeadline = {
    readonly phase: DeadlinePhase;
    readonly inMs: number;
};
