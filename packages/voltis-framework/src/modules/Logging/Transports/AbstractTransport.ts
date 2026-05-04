import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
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
        const formattedLine = this.formatter.format(record);
        await this.writeFormattedRecord(record, formattedLine);
    }

    public handleSync(record: LogRecord): void
    {
        const formattedLine = this.formatter.format(record);
        this.writeFormattedRecordSync(record, formattedLine);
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
