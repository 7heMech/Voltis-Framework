import type { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import type { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";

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
     * The normal path: a record from the logger's queue, which the
     * transport may take its time over. The logger awaits it before it
     * hands the transport its next record.
     */
    handle(record: WrittenLogRecord): Promise<void> | void;

    /**
     * Asked in place of {@link handle} when the logger cannot wait: for
     * every `fatal()` record, for a record logged once a shutdown has
     * begun, and for the lines written before the queue is set up. The
     * process may end as soon as this returns, so the transport writes the
     * record before it returns, and says whether it did.
     *
     * `Written` is for a write that has finished, such as a line appended
     * to a file. A transport that cannot finish one in time, as one that
     * sends records over a network cannot, answers `NotWritten` and keeps
     * nothing: the logger hands the record to its {@link handle} from the
     * queue, behind the records already waiting there. A process that
     * exits first, as after `fatal(..., { exit: true })`, never hands it
     * on, so a transport that must not lose such a record writes it
     * somewhere of its own here and answers `Written`.
     *
     * When no transport answers `Written` for a record that must not be
     * lost, such as the report of a fatal failure, the framework writes it
     * to stderr as well. So never answer `Written` for a write that has
     * only been started.
     */
    writeImmediately(record: WrittenLogRecord): ImmediateWriteOutcome;

    flush(): Promise<void>;

    close(): Promise<void>;
}
