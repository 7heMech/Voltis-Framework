import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Stamps `extra.tsHiRes` with a high-resolution timestamp (`performance.now()`).
 *
 * The record's `timestamp` (a `Date`) is set at record creation by the
 * {@link Logger}; this processor adds a sub-millisecond reading useful for
 * relative ordering and duration calculations within a single process run.
 */
export class TimestampProcessor implements ProcessorContract
{
    public process(record: LogRecord): LogRecord
    {
        record.extra.tsHiRes = performance.now();
        return record;
    }
}
