import type { DriverCursorBatch } from "#voltis/modules/Database/Types/DriverCursorBatch";

/**
 * The pull handle `DriverConnection.openCursor()` returns: one open
 * server-side cursor, read a batch at a time.
 *
 *   - `read()` resolves the next batch. An exhausted cursor resolves
 *     `{ rows: [], columnNames }` — the empty batch IS the
 *     end-of-stream signal — and a read after `close()` resolves the
 *     empty batch too. A query-class failure rejects with the
 *     translated error and leaves the connection usable; a lost or
 *     deliberately closed connection rejects with
 *     `ConnectionLostError`.
 *   - `close()` is idempotent and ALWAYS settles. Implementations
 *     skip the native close once the connection is unusable or any
 *     read has failed — a native close waits on a ready signal a
 *     terminated backend never sends and an errored cursor may
 *     never see — and the skip leaves nothing behind: the failure
 *     already destroyed the portal server-side.
 */
export interface DriverCursor
{
    read(): Promise<DriverCursorBatch>;
    close(): Promise<void>;
}
