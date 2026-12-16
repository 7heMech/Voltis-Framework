import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
import { resetGlobalLogger, setGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FileTransport } from "#voltis/modules/Logging/Transports/FileTransport";
import {
    createTempLogDirectory,
    removeTempLogDirectory,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogFileReader } from "./LogFileReader";

/**
 * The feature tier's reader of JSON log files: every record a file
 * holds, in the order written, and a wait that hands back the records
 * up to the one awaited once the logger's stream has written it, or
 * fails naming what it waited for.
 */

/** A logger writing JSON lines to the file, bound as the global logger the reader flushes. */
function bindFileLogger(logFilePath: string): Logger
{
    const logger = new Logger({
        minimumLevel: LogLevel.DEBUG,
        defaultChannel: "Test",
        transports: [new FileTransport({ absolutePath: logFilePath, formatter: new JsonFormatter() })],
        processors: [],
        queueMaxSize: 100,
    });

    setGlobalLogger(logger);

    return logger;
}

describe("LogFileReader", () => {
    let temporaryDirectory: string;
    let logFilePath: string;
    let logger: Logger;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory();
        logFilePath = joinPath(temporaryDirectory, "storage", "logs", "app.log");
        logger = bindFileLogger(logFilePath);
    });

    afterEach(async () => {
        await logger.close();
        resetGlobalLogger();
        removeTempLogDirectory(temporaryDirectory);
    });

    test("entries() reads every JSON line in the order written, passing over blank lines and a line not yet ended", async () => {
        await mkdir(dirnamePath(logFilePath), { recursive: true });
        await writeFile(logFilePath, [
            JSON.stringify({ ts: "t1", level: "info", channel: "App", message: "first", context: {}, extra: {} }),
            "",
            JSON.stringify({ ts: "t2", level: "warn", channel: "Database", message: "second", context: { count: 2 }, extra: {} }),
            "{\"ts\":\"t3\",\"level\":\"in",
        ].join("\n"), "utf-8");

        const entries = await LogFileReader.entries(logFilePath);

        expect(entries.map((entry) => entry.message)).toEqual(["first", "second"]);
        expect(entries[1]).toEqual({
            ts: "t2",
            level: "warn",
            channel: "Database",
            message: "second",
            context: { count: 2 },
            extra: {},
        });
    });

    test("entriesThrough() hands back every record up to and including the awaited one, once the logger has written it", async () => {
        logger.channel("App").info("before");
        logger.channel("Witness").info("awaited", { key: "case-1" });
        logger.channel("App").info("after");

        const entries = await LogFileReader.entriesThrough(
            logFilePath,
            "the witness for case-1",
            (entry) => entry.channel === "Witness" && entry.context["key"] === "case-1"
        );

        expect(entries.map((entry) => entry.message)).toEqual(["before", "awaited"]);
    });

    test("reads a file another process wrote when this process has no logger, as for a spawned application", async () => {
        await logger.close();
        resetGlobalLogger();
        await mkdir(dirnamePath(logFilePath), { recursive: true });
        await writeFile(
            logFilePath,
            JSON.stringify({ ts: "t1", level: "fatal", channel: "Application", message: "from the child", context: {}, extra: {} }) + "\n",
            "utf-8"
        );

        expect((await LogFileReader.entries(logFilePath)).map((entry) => entry.message)).toEqual(["from the child"]);
        expect((await LogFileReader.entriesThrough(logFilePath, "the child's record", (entry) => entry.level === "fatal"))
            .map((entry) => entry.message)).toEqual(["from the child"]);

        // The teardown closes and resets the logger again; give it one to close.
        logger = bindFileLogger(logFilePath);
    });

    test("entriesThrough() fails naming the record awaited and the messages it read, when none arrives in time", async () => {
        logger.channel("App").info("unrelated");

        const failure = await LogFileReader.entriesThrough(
            logFilePath,
            "the witness for case-2",
            (entry) => entry.channel === "Witness",
            200
        ).then(() => null, (rejection: unknown) => rejection);

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toContain("No record matching the witness for case-2");
        expect((failure as Error).message).toContain("within 200ms");
        expect((failure as Error).message).toContain("[\"unrelated\"]");
    });
});
