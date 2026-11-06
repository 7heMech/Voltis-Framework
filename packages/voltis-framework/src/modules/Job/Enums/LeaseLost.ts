/**
 * What happens to a job whose worker's lease lapsed: the worker crashed or
 * was cut off, and nobody knows how far the job got.
 *
 * - `Retry`: another worker runs it again, using an attempt.
 * - `Fail`: it moves to `failed_jobs` and its `failed()` hook runs. A job
 *   can still retry on an error it reports itself, so this suits one that
 *   is safe to retry when it knows it failed, and not when nobody knows.
 */
export const LeaseLost = {
    Retry: "retry",
    Fail: "fail",
} as const;

export type LeaseLost = typeof LeaseLost[keyof typeof LeaseLost];
