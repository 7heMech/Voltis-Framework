import type { ProcessorContract } from "#voltis/modules/Logging/Contracts/ProcessorContract";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";

/**
 * Attaches a snapshot of the process's memory usage to each record.
 *
 * Reports `rss` (resident set size) and `heapUsed` in bytes. Disabled by
 * default in `LoggerConfigurator` because every call costs a syscall — turn
 * it on per-environment via `config('logging.processors.memory')` when memory
 * pressure is being investigated.
 */
export class MemoryProcessor implements ProcessorContract
{
    public process(record: LogRecord): LogRecord
    {
        const memoryUsage = process.memoryUsage();

        record.extra.memory = {
            rss: memoryUsage.rss,
            heapUsed: memoryUsage.heapUsed,
        };

        return record;
    }
}
