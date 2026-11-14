/**
 * Why a worker fails a job without running it, after a worker before it was
 * lost holding the job:
 *
 * - `attempts-used`: the job was on its last attempt.
 * - `lease-lost`: the job declares `LeaseLost.Fail`.
 * - `run-once-started`: the job is a `runOnce` job that had started.
 * - `run-once-reclaims-used`: the job is a `runOnce` job that never started,
 *   but has been reclaimed as many times as such a job may be.
 */
export type WorkerLossReason = "attempts-used" | "lease-lost" | "run-once-started" | "run-once-reclaims-used";
