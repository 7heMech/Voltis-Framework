import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Discards every record it receives. Useful in tests that want to silence
 * logging without disabling the queue, and as a last-resort sink when you
 * want a logger that absolutely cannot produce output.
 *
 * `bubble` is `true` by default like the other transports — but if it is the
 * only configured transport, the bubble setting is irrelevant.
 */
export class NullTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.SILENT;
    public readonly bubble: boolean = true;
    public readonly writesSynchronously: boolean = false;

    public handle(_record: WrittenLogRecord): Promise<void>
    {
        return Promise.resolve();
    }

    public handleSync(_record: WrittenLogRecord): void
    {
        // intentional no-op
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }
}
