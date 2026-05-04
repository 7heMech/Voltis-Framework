import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Processor — middleware for log records.
 *
 * Every processor runs once per record, in registration order, before any
 * transport is invoked. Processors typically attach metadata to `record.extra`
 * (request id, memory snapshot, environment name, source location, …) without
 * mutating the immutable parts of the record.
 *
 * Returning `record` (rather than a new object) is the common case; the return
 * type allows wrapping/replacement for advanced uses.
 */
export interface ProcessorContract
{
    process(record: LogRecord): LogRecord;
}
