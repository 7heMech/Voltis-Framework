/**
 * Why a queue worker stopped taking jobs:
 *
 * - `stopped`: it was asked to stop, by a signal.
 * - `max-jobs`: it took the number of jobs it was given.
 * - `max-runtime`: it ran for the time it was given.
 * - `job-outlived-timeout`: a job's code kept running after its attempt
 *   ended, so the worker exits rather than let that code linger.
 * - `lease-thread-lost`: its lease thread died, so it exits rather than take
 *   another job without one.
 *
 * Every ending but `stopped` is a recycle: the process exits with code 0, for
 * whatever runs it to start a fresh one.
 */
export type QueueWorkerEnding =
    | { readonly reason: "stopped" }
    | { readonly reason: "max-jobs" }
    | { readonly reason: "max-runtime" }
    | { readonly reason: "job-outlived-timeout" }
    | { readonly reason: "lease-thread-lost" };
