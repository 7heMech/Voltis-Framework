// Composed over `minimal-app` as `modules/CrashProbe/Infrastructure/Logging/HandedLaterFileTransport.ts`.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * A transport that cannot write a record before it returns, standing in
 * for one that reports to an error tracker over a network. The
 * uncaught-failure feature tests add it beside the app's log file to prove
 * that a fatal record still reaches such a transport before the process
 * exits.
 *
 * It answers `NotWritten` to `writeImmediately()` and keeps nothing, so
 * the only way a record gets into its file is the logger handing it to
 * `handle()` from the queue. Each record `handle()` is given is appended
 * to `absolutePath` as the JSON line the app's own log file would hold, so
 * a test reads both files the same way. It takes records of `error` level
 * and above.
 */
export class HandedLaterFileTransport implements TransportContract
{
    public static readonly displayName: string = "HandedLaterFileTransport";

    public readonly minimumLevel: LogLevel = LogLevel.ERROR;

    public readonly bubble: boolean = true;

    private readonly formatter: JsonFormatter = new JsonFormatter();

    public constructor(private readonly absolutePath: string) {}

    public async handle(record: WrittenLogRecord): Promise<void>
    {
        await mkdir(dirname(this.absolutePath), { recursive: true });
        await appendFile(this.absolutePath, `${this.formatter.format(record)}\n`, "utf-8");
    }

    public writeImmediately(_record: WrittenLogRecord): ImmediateWriteOutcome
    {
        return ImmediateWriteOutcome.NotWritten;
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
