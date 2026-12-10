/**
 * What happened to a record sent through the logger's synchronous path:
 *
 * - `Written`: at least one transport answered `Written` when asked to
 *   write it immediately (`TransportContract.writeImmediately()`).
 * - `BelowMinimumLevel`: the level gate dropped it, so no transport was
 *   asked.
 * - `NotWritten`: it passed the level gate and no transport wrote it. Each
 *   transport either takes only records of a higher level, failed while
 *   writing, or answered `NotWritten`, in which case the logger has queued
 *   the record for that transport's `handle()`.
 */
export const SynchronousDispatchOutcome = {
    Written: "written",
    BelowMinimumLevel: "below-minimum-level",
    NotWritten: "not-written",
} as const;

export type SynchronousDispatchOutcome = typeof SynchronousDispatchOutcome[keyof typeof SynchronousDispatchOutcome];
