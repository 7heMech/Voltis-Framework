import type { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Transport — destination for log records. A {@link Logger} fans every record
 * out to all configured transports in order.
 *
 * A transport receives each record as a {@link WrittenLogRecord}: the
 * logger has already put every value in its plain, readable form and
 * hidden the secrets the masking rules name, so a transport cannot write a
 * value those rules hide. One that needs a live object, such as the
 * `Error` that was thrown, reads it from `record.asLogged()`.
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

    /**
     * Whether a record handed to {@link handleSync} has been written by the
     * time that call returns: `true` for a transport that writes to the
     * console or appends to a file, `false` for one that buffers the record,
     * sends it later, or discards it.
     *
     * The logger counts a record sent through its synchronous path as
     * written only by a transport that declares `true`. When none wrote a
     * record that must not be lost, such as the report of a fatal failure,
     * the framework writes it to stderr as well, so a transport must never
     * declare `true` for a write it has only started.
     */
    readonly writesSynchronously: boolean;

    handle(record: WrittenLogRecord): Promise<void> | void;

    /**
     * Synchronous fast path for fatal/startup logs that must reach disk before
     * the process can safely continue (or exit). A transport that cannot
     * write synchronously, such as one that sends records over a network,
     * keeps the record here and sends it from its next `handle()` or its
     * `flush()`, and declares {@link writesSynchronously} `false`.
     */
    handleSync(record: WrittenLogRecord): void;

    flush(): Promise<void>;

    close(): Promise<void>;
}
