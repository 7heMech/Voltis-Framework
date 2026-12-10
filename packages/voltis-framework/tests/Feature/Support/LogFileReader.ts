import { readFile } from "node:fs/promises";
import { hasGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/** A value as a JSON log line carries it. */
export type LoggedValue =
    | string
    | number
    | boolean
    | null
    | readonly LoggedValue[]
    | { readonly [key: string]: LoggedValue };

/** One record as the file transport's `json` format writes it, one per line. */
export type LoggedEntry = {
    readonly ts: string;
    readonly level: string;
    readonly channel: string;
    readonly message: string;
    readonly context: { readonly [key: string]: LoggedValue };
    readonly extra: { readonly [key: string]: LoggedValue };
};

/**
 * Reads back what an application logged to a file in the `json` format,
 * so a suite can assert on what the framework recorded while serving a
 * request or running a command.
 *
 * When this process has a logger, each read flushes it first, which hands
 * every queued record to the file transport. A file a spawned application
 * wrote is read as it stands: this process has no logger of its own then,
 * and the spawned one writes its records itself. The transport's stream then writes them
 * to disk on its own, in the order they were logged, so a record logged
 * just before a read may not be in the file yet: a suite that must see
 * one waits for it with {@link entriesThrough}.
 */
export class LogFileReader
{
    public static readonly displayName: string = "LogFileReader";

    // Long enough for a loaded machine; a wait that runs this long has
    // waited for a record that is never written.
    private static readonly DEFAULT_WAIT_TIMEOUT_MS: number = 5_000;

    private static readonly POLL_INTERVAL_MS: number = 10;

    /** Every record the file holds, in the order they were written. */
    public static async entries(logFilePath: string): Promise<readonly LoggedEntry[]>
    {
        await LogFileReader.flushThisProcessLogger();

        const logText = await readFile(logFilePath, "utf-8");

        return LogFileReader.parse(logText);
    }

    /**
     * Waits until the file holds a record `isAwaited` accepts, and hands
     * back every record up to and including the first one it accepts:
     * every record logged before that one was written before it. A file
     * not created yet holds no record. Fails, naming the record awaited
     * and the messages read, once `timeoutMs` passes without one.
     */
    public static async entriesThrough(
        logFilePath: string,
        awaitedRecord: string,
        isAwaited: (entry: LoggedEntry) => boolean,
        timeoutMs: number = LogFileReader.DEFAULT_WAIT_TIMEOUT_MS
    ): Promise<readonly LoggedEntry[]>
    {
        const deadline = performance.now() + timeoutMs;
        let lastRead: readonly LoggedEntry[] = [];

        while (true)
        {
            await LogFileReader.flushThisProcessLogger();

            lastRead = await LogFileReader.readIfWritten(logFilePath);

            const awaitedIndex = lastRead.findIndex(isAwaited);

            if (awaitedIndex !== -1)
            {
                return lastRead.slice(0, awaitedIndex + 1);
            }

            if (performance.now() >= deadline)
            {
                throw new Error(
                    `No record matching ${awaitedRecord} reached '${logFilePath}' within ${timeoutMs}ms. ` +
                    `Read ${lastRead.length}: ${JSON.stringify(lastRead.map((entry) => entry.message))}`
                );
            }

            await Bun.sleep(LogFileReader.POLL_INTERVAL_MS);
        }
    }

    /** Flushes this process's logger, when it has one: an application booted in-process. */
    private static async flushThisProcessLogger(): Promise<void>
    {
        if (hasGlobalLogger())
        {
            await flushTestLogger();
        }
    }

    private static async readIfWritten(logFilePath: string): Promise<readonly LoggedEntry[]>
    {
        const logFile = Bun.file(logFilePath);

        if (await logFile.exists() === false)
        {
            return [];
        }

        return LogFileReader.parse(await logFile.text());
    }

    /**
     * The records in the file's text. Only complete lines count: the
     * stream writes each record and its newline together, so a line not
     * yet ended by one is still being written.
     */
    private static parse(logText: string): readonly LoggedEntry[]
    {
        const lastNewlineIndex = logText.lastIndexOf("\n");

        return logText
            .slice(0, lastNewlineIndex + 1)
            .split("\n")
            .filter((line) => line.trim() !== "")
            .map((line) => JSON.parse(line) as LoggedEntry);
    }
}
