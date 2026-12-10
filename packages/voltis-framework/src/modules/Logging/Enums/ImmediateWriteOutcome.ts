/**
 * What a transport did with a record it was asked to write immediately
 * (`TransportContract.writeImmediately()`):
 *
 * - `Written`: the record is written. A line appended to a file or handed
 *   to the console is written; a record kept in memory, or a request that
 *   has only been started, is not.
 * - `NotWritten`: the transport could not write it before returning, as a
 *   transport that sends records over a network cannot. The logger hands
 *   the record to that transport's `handle()` from its queue, behind the
 *   records already waiting there.
 */
export const ImmediateWriteOutcome = {
    Written: "written",
    NotWritten: "not-written",
} as const;

export type ImmediateWriteOutcome = typeof ImmediateWriteOutcome[keyof typeof ImmediateWriteOutcome];
