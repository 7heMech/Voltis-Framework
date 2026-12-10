import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import type { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";

export type AbstractTransportOptions = {
    readonly minimumLevel?: LogLevel;
    readonly bubble?: boolean;
    readonly formatter: FormatterContract;
};

/**
 * Shared base for built-in transports. Owns level, bubble, and formatter
 * wiring; subclasses implement only the actual write semantics in
 * `writeFormattedRecord` / `writeFormattedRecordImmediately`.
 *
 * A formatter that declares `escapesUnsafeCharacters: true`, as both
 * built-in formatters do, escapes every field it writes, and receives each
 * record unchanged. For any other formatter, the record's `message` passes
 * through {@link LogMessageSanitiser} first, so an injected line break, ANSI
 * escape or bidi control in it cannot forge a log entry, rewrite a tailing
 * terminal or reorder the displayed line. Every transport that extends this
 * class, built-in or userland, applies this rule.
 */
export abstract class AbstractTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel;
    public readonly bubble: boolean;

    protected readonly formatter: FormatterContract;

    public constructor(options: AbstractTransportOptions)
    {
        this.minimumLevel = options.minimumLevel ?? LogLevel.DEBUG;
        this.bubble = options.bubble ?? true;
        this.formatter = options.formatter;
    }

    public async handle(record: WrittenLogRecord): Promise<void>
    {
        const recordToFormat = this.sanitiseMessageUnlessFormatterEscapes(record);
        const formattedLine = this.formatter.format(recordToFormat);
        await this.writeFormattedRecord(recordToFormat, formattedLine);
    }

    public writeImmediately(record: WrittenLogRecord): ImmediateWriteOutcome
    {
        const recordToFormat = this.sanitiseMessageUnlessFormatterEscapes(record);
        const formattedLine = this.formatter.format(recordToFormat);

        return this.writeFormattedRecordImmediately(recordToFormat, formattedLine);
    }

    /**
     * Hands back the record itself when the formatter escapes its own
     * output, or when the message holds no unsafe character, and otherwise
     * a copy with the message escaped: the caller's record is never changed,
     * since the other transports receive the same record.
     */
    private sanitiseMessageUnlessFormatterEscapes(record: WrittenLogRecord): WrittenLogRecord
    {
        if (this.formatter.escapesUnsafeCharacters === true)
        {
            return record;
        }

        const sanitisedMessage = LogMessageSanitiser.sanitise(record.message);

        if (sanitisedMessage === record.message)
        {
            return record;
        }

        return { ...record, message: sanitisedMessage };
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }

    protected abstract writeFormattedRecord(record: WrittenLogRecord, formattedLine: string): Promise<void>;

    /**
     * Writes the line before returning, and says whether it did. Every
     * subclass answers for itself, and there is no default: one that keeps
     * the line to write later answers `NotWritten`, and would otherwise
     * have a line it had not written counted as written. See
     * {@link TransportContract.writeImmediately}.
     */
    protected abstract writeFormattedRecordImmediately(
        record: WrittenLogRecord,
        formattedLine: string
    ): ImmediateWriteOutcome;
}
