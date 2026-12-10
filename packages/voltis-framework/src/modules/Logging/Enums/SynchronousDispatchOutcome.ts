/**
 * What happened to a record sent through the logger's synchronous path:
 *
 * - `Written`: at least one transport that writes synchronously
 *   (`TransportContract.writesSynchronously`) wrote it.
 * - `BelowMinimumLevel`: the level gate dropped it, so no transport was
 *   handed it.
 * - `NotWritten`: it passed the level gate and no such transport wrote it.
 *   Each transport either takes only records of a higher level, failed
 *   while writing, or does not write synchronously: it buffers the record,
 *   sends it later, or discards it.
 */
export const SynchronousDispatchOutcome = {
    Written: "written",
    BelowMinimumLevel: "below-minimum-level",
    NotWritten: "not-written",
} as const;

export type SynchronousDispatchOutcome = typeof SynchronousDispatchOutcome[keyof typeof SynchronousDispatchOutcome];
