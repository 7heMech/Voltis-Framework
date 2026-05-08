import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

export type AbstractTransportOptions = {
    readonly minimumLevel?: LogLevel;
    readonly bubble?: boolean;
    readonly formatter: FormatterContract;
};

/**
 * Shared base for built-in transports. Owns level, bubble, and formatter
 * wiring; subclasses implement only the actual write semantics in
 * `writeFormattedRecord` / `writeFormattedRecordSync`.
 *
 * Every record passes through {@link LogMessageSanitiser} before reaching the
 * formatter, so injected newlines, ANSI escapes, and other control characters
 * in `record.message` cannot forge fake log entries or rewrite a tailing
 * terminal. This baseline protection applies to every built-in transport and
 * to any userland transport that extends this class.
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

    public async handle(record: LogRecord): Promise<void>
    {
        const safeRecord = this.sanitiseRecord(record);
        const formattedLine = this.formatter.format(safeRecord);
        await this.writeFormattedRecord(safeRecord, formattedLine);
    }

    public handleSync(record: LogRecord): void
    {
        const safeRecord = this.sanitiseRecord(record);
        const formattedLine = this.formatter.format(safeRecord);
        this.writeFormattedRecordSync(safeRecord, formattedLine);
    }

    private sanitiseRecord(record: LogRecord): LogRecord
    {
        const safeMessage = LogMessageSanitiser.sanitise(record.message);

        if (safeMessage === record.message)
        {
            return record;
        }

        return { ...record, message: safeMessage };
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }

    protected abstract writeFormattedRecord(record: LogRecord, formattedLine: string): Promise<void>;

    protected abstract writeFormattedRecordSync(record: LogRecord, formattedLine: string): void;
}
