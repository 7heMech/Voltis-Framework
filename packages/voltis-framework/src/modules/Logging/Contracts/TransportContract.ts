import type { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Transport — destination for log records. A {@link Logger} fans every record
 * out to all configured transports in order.
 *
 * Transports own their own minimum level (so a console transport can stay at
 * `DEBUG` while a file transport stays at `WARN+`), and may opt out of the
 * default fan-out by setting `bubble = false` to stop subsequent transports
 * from receiving the same record once this one has handled it.
 */
export interface TransportContract
{
    readonly minimumLevel: LogLevel;

    /**
     * When `false`, the logger stops propagation after this transport handles
     * the record. Defaults to `true`. Useful for routing ERROR+ records to a
     * dedicated error log without duplicating them in the general application
     * log.
     */
    readonly bubble: boolean;

    handle(record: LogRecord): Promise<void> | void;

    /**
     * Synchronous fast path for fatal/startup logs that must reach disk before
     * the process can safely continue (or exit). Implementations that cannot
     * write synchronously (rare on Bun) may fall back to `handle()` — but
     * console and file transports both have legitimate sync paths.
     */
    handleSync(record: LogRecord): void;

    flush(): Promise<void>;

    close(): Promise<void>;
}
