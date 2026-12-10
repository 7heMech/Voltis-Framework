/**
 * What the logger does with a record it was asked to write immediately
 * when no transport answered `Written`:
 *
 * - `WriteToStderr`: the logger writes the record to stderr itself, as
 *   `fatal()` asks, since the process may end before the queue hands the
 *   record to a transport.
 * - `LeftToCaller`: the logger only answers `NotWritten`, and the caller
 *   reports the record its own way, as the framework's reports of
 *   uncaught failures do.
 */
export const UnwrittenRecordFallback = {
    WriteToStderr: "write-to-stderr",
    LeftToCaller: "left-to-caller",
} as const;

export type UnwrittenRecordFallback = typeof UnwrittenRecordFallback[keyof typeof UnwrittenRecordFallback];
