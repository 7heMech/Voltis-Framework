/**
 * What is wrong with the queue's wiring:
 *
 * - `job-kernel-not-connected`: a job was queued on a sync connection before
 *   the Queue module's `boot()` connected the job runtime.
 * - `job-kernel-already-connected`: `connectJobKernel()` was called again.
 */
export type QueueWiringReason = "job-kernel-not-connected" | "job-kernel-already-connected";
