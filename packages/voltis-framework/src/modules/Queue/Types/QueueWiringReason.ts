/**
 * What is wrong with the queue's wiring:
 *
 * - `job-kernel-not-connected`: a job was queued on a sync connection before
 *   the Queue module's `boot()` connected the job runtime.
 * - `job-kernel-already-connected`: `connectJobKernel()` was called again.
 * - `framework-jobs-already-connected`: `connectFrameworkJobs()`, which the
 *   Queue module calls once per boot, was called again.
 * - `schedule-registration-already-opened`: `openScheduleRegistration()`,
 *   which the kernel calls once per boot to run the modules' `schedule()`
 *   hooks, was called again.
 * - `schedule-registration-not-closed`: the schedule was asked for before
 *   every module had declared its entries, so it is not yet known.
 */
export type QueueWiringReason =
    | "job-kernel-not-connected"
    | "job-kernel-already-connected"
    | "framework-jobs-already-connected"
    | "schedule-registration-already-opened"
    | "schedule-registration-not-closed";
