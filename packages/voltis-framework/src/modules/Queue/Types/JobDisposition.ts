/**
 * What a worker does with the row it just reserved:
 *
 * - `run`: runs it.
 * - `fail`: fails it without running it, because a worker before this one was
 *   lost holding it:
 *   - `attempts-used`: on its last attempt.
 *   - `lease-lost`: and it declared `LeaseLost.Fail`.
 *   - `run-once-started`: and it is a `runOnce` job that had started.
 *   - `run-once-reclaims-used`: and it is a `runOnce` job that never started,
 *     but has been reclaimed as many times as such a job may be.
 */
export type JobDisposition =
    | { readonly action: "run" }
    | {
        readonly action: "fail";
        readonly reason: "attempts-used" | "lease-lost" | "run-once-started" | "run-once-reclaims-used";
    };
