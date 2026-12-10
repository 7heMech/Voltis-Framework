import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { AbstractTransport } from "@voltis/modules/Logging/Transports/AbstractTransport";
import type { AbstractTransportOptions } from "@voltis/modules/Logging/Transports/AbstractTransport";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Writes formatted log lines to the process's stdout/stderr.
 *
 * Records at WARN and above go to stderr, everything else to stdout — this
 * mirrors typical Unix conventions and lets log aggregators that scrape both
 * streams classify severity without parsing the formatted line.
 *
 * `console.log` and `console.error` are inherently synchronous on Node/Bun, so
 * a record from the queue and one written immediately take the same write.
 */
export class ConsoleTransport extends AbstractTransport
{
    public constructor(options: AbstractTransportOptions)
    {
        super(options);
    }

    protected override writeFormattedRecord(record: WrittenLogRecord, formattedLine: string): Promise<void>
    {
        this.writeLineToConsole(record, formattedLine);
        return Promise.resolve();
    }

    protected override writeFormattedRecordImmediately(
        record: WrittenLogRecord,
        formattedLine: string
    ): ImmediateWriteOutcome
    {
        this.writeLineToConsole(record, formattedLine);

        // The line is handed to stdout or stderr before the write returns.
        return ImmediateWriteOutcome.Written;
    }

    private writeLineToConsole(record: WrittenLogRecord, formattedLine: string): void
    {
        if (record.level >= LogLevel.WARN)
        {
            // eslint-disable-next-line no-console -- writing to the terminal is this transport's job
            console.error(formattedLine);
            return;
        }

        // eslint-disable-next-line no-console -- writing to the terminal is this transport's job
        console.log(formattedLine);
    }
}
