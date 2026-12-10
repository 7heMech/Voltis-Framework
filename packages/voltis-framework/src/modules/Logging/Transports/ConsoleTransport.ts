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
 * the sync path is identical to the async path. The async path still exists
 * because the queue's drain loop awaits each transport.
 */
export class ConsoleTransport extends AbstractTransport
{
    // The line is handed to stdout or stderr before the write returns.
    public override readonly writesSynchronously: boolean = true;

    public constructor(options: AbstractTransportOptions)
    {
        super(options);
    }

    protected override writeFormattedRecord(record: WrittenLogRecord, formattedLine: string): Promise<void>
    {
        this.writeFormattedRecordSync(record, formattedLine);
        return Promise.resolve();
    }

    protected override writeFormattedRecordSync(record: WrittenLogRecord, formattedLine: string): void
    {
        if (record.level >= LogLevel.WARN)
        {
            // eslint-disable-next-line no-console
            console.error(formattedLine);
            return;
        }

        // eslint-disable-next-line no-console
        console.log(formattedLine);
    }
}
