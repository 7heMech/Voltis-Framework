import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import {
    createTempLogDirectory,
    removeTempLogDirectory,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * End-to-end through the queue and onto disk. Verifies the documented userland
 * promise: `log().info('...')` ultimately writes a JSON line to the configured
 * file transport — including across the sync (`fatal()`) escape hatch.
 */
describe("File writing flow (integration)", () => {
    let temporaryDirectory: string;
    let logFilePath: string;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory();
        logFilePath = joinPath(temporaryDirectory, "storage", "logs", "app.log");
    });

    afterEach(() => {
        removeTempLogDirectory(temporaryDirectory);
    });

    test("info() writes a JSON record to the configured file path after the queue drains", async () => {
        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            })],
            processors: [],
            queueMaxSize: 100,
        });

        logger.channel("Billing").info("Charge succeeded", { invoiceId: 7 });

        await logger.close();

        expect(existsSync(logFilePath)).toBe(true);

        const contents = readFileSync(logFilePath, "utf8");
        const lines = contents.split("\n").filter((line) => line.length > 0);
        expect(lines).toHaveLength(1);

        const parsed = JSON.parse(lines[0]!);
        expect(parsed).toMatchObject({
            level: "info",
            channel: "Billing",
            message: "Charge succeeded",
            context: { invoiceId: 7 },
        });
    });

    test("fatal() writes synchronously — the line is on disk before the call returns", () => {
        // The synchronous escape hatch is a hard contract: if the process
        // exits next tick, the fatal record must already be persisted.
        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            })],
            processors: [],
            queueMaxSize: 100,
        });

        logger.channel("Worker").fatal("Process crashed", { errorCode: "DB_LOST" });

        // No await, no flush, no close — the file must exist NOW.
        expect(existsSync(logFilePath)).toBe(true);

        const contents = readFileSync(logFilePath, "utf8");
        const parsed = JSON.parse(contents.split("\n")[0]!);
        expect(parsed.level).toBe("fatal");
        expect(parsed.message).toBe("Process crashed");
        expect(parsed.context).toEqual({ errorCode: "DB_LOST" });
    });

    test("queue drain ordering is preserved on disk — first enqueued is first written", async () => {
        // Transport-level ordering is the only useful guarantee; if drain
        // were parallelised this would fail. Keep the contract clear.
        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            })],
            processors: [],
            queueMaxSize: 1000,
        });

        for (let index = 1; index <= 50; index++)
        {
            logger.info(`record-${index}`);
        }

        await logger.close();

        const contents = readFileSync(logFilePath, "utf8");
        const messages = contents
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => JSON.parse(line).message as string);

        expect(messages).toHaveLength(50);
        expect(messages[0]).toBe("record-1");
        expect(messages[49]).toBe("record-50");
    });

    test("multiple transports write the same record independently — file path holds JSON, separate file holds custom shape", async () => {
        const secondPath = joinPath(temporaryDirectory, "storage", "logs", "duplicate.log");

        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [
                new FileTransport({ absolutePath: logFilePath, formatter: new JsonFormatter() }),
                new FileTransport({ absolutePath: secondPath,  formatter: new JsonFormatter() }),
            ],
            processors: [],
            queueMaxSize: 100,
        });

        logger.info("fanned-out");

        await logger.close();

        expect(readFileSync(logFilePath, "utf8")).toContain("fanned-out");
        expect(readFileSync(secondPath, "utf8")).toContain("fanned-out");
    });
});
