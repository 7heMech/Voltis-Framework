import type { WorkerLossReason } from "#voltis/modules/Job/Types/WorkerLossReason";

/**
 * What a worker does with the row it just reserved:
 *
 * - `run`: runs it.
 * - `fail`: fails it without running it, because a worker before this one was
 *   lost holding it. `reason` says why, in the words `JobWorkerLostError`
 *   carries to the job's `failed()` hook.
 */
export type JobDisposition =
    | { readonly action: "run" }
    | { readonly action: "fail"; readonly reason: WorkerLossReason };
