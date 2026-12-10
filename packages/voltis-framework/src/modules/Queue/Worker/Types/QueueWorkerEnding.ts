/**
 * Why a queue worker stopped taking jobs:
 *
 * - `stopped`: it was asked to stop, by a signal.
 * - `stopped-after-fatal-failure`: a fatal failure in its process made it
 *   stop. The process exits with code 1.
 * - `max-jobs`: it took the number of jobs it was given, from the
 *   application's queues.
 * - `max-runtime`: it ran for the time it was given.
 * - `job-outlived-timeout`: a job's code kept running after its attempt
 *   ended, so the worker exits rather than let that code linger. It names
 *   the job, whose code may still be running as the process exits.
 * - `lease-thread-lost`: its lease thread died, so it exits rather than take
 *   another job without one.
 *
 * Every ending but the two stops is a recycle: the process exits with code
 * 0, for whatever runs it to start a fresh one. The one exception is
 * `job-outlived-timeout` in a worker a fatal failure had already stopped:
 * the worker's ending line says so, and the process exits with code 1.
 */
export type QueueWorkerEnding =
    | { readonly reason: "stopped" }
    | { readonly reason: "stopped-after-fatal-failure" }
    | { readonly reason: "max-jobs" }
    | { readonly reason: "max-runtime" }
    | { readonly reason: "job-outlived-timeout"; readonly jobId: string; readonly jobName: string }
    | { readonly reason: "lease-thread-lost" };
