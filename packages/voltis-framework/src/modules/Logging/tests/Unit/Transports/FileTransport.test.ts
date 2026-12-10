import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import {
    createTempLogDirectory,
    createWrittenTestLogRecord,
    removeTempLogDirectory,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("FileTransport (real disk writes)", () => {
    let temporaryDirectory: string;
    let logFilePath: string;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory();
        logFilePath = joinPath(temporaryDirectory, "nested", "app.log");
    });

    afterEach(() => {
        removeTempLogDirectory(temporaryDirectory);
    });

    describe("appendLine (async)", () => {
        test("creates the parent directory on first write so userland never has to pre-create storage/logs/", async () => {
            // The transport accepts a deeply-nested path and conjures the
            // intermediate directories on its first write — `storage/logs/`
            // does not need to exist in the scaffolded project.
            const transport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            await transport.handle(createWrittenTestLogRecord({ message: "first-line" }));
            await transport.close();

            expect(existsSync(logFilePath)).toBe(true);
            expect(existsSync(joinPath(temporaryDirectory, "nested"))).toBe(true);
        });

        test("writes one record per line — every record is followed by a single newline", async () => {
            const transport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            for (let index = 1; index <= 3; index++)
            {
                await transport.handle(createWrittenTestLogRecord({ message: `record-${index}` }));
            }

            // close() drains the underlying WriteStream so the bytes are on
            // disk before we assert against the file contents.
            await transport.close();

            const fileContents = readFileSync(logFilePath, "utf8");
            const nonEmptyLines = fileContents.split("\n").filter((line) => line.length > 0);

            expect(nonEmptyLines).toHaveLength(3);

            for (let index = 0; index < nonEmptyLines.length; index++)
            {
                const parsed = JSON.parse(nonEmptyLines[index]!);
                expect(parsed.message).toBe(`record-${index + 1}`);
            }
        });

        test("appends to an existing file — never truncates content from previous process runs", async () => {
            // The use of O_APPEND means a Voltis app that crashes and restarts
            // never destroys the prior log; new records always land at the end.
            const firstTransport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            await firstTransport.handle(createWrittenTestLogRecord({ message: "before-restart" }));
            await firstTransport.close();

            // Simulate a process restart by constructing a new transport
            // against the same file.
            const secondTransport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            await secondTransport.handle(createWrittenTestLogRecord({ message: "after-restart" }));
            await secondTransport.close();

            const fileContents = readFileSync(logFilePath, "utf8");
            expect(fileContents).toContain("before-restart");
            expect(fileContents).toContain("after-restart");

            const lineCount = fileContents.split("\n").filter((line) => line.length > 0).length;
            expect(lineCount).toBe(2);
        });
    });

    describe("appendLineSync (sync escape hatch)", () => {
        test("writes synchronously and returns before close() is called", () => {
            // The fatal() path takes this branch — the file must contain the
            // line before the transport's promise machinery is involved.
            const transport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            transport.writeImmediately(createWrittenTestLogRecord({ message: "fatal-line" }));

            const fileContents = readFileSync(logFilePath, "utf8");
            expect(fileContents).toContain("fatal-line");
        });

        test("creates the parent directory synchronously on first sync write", () => {
            const transport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            transport.writeImmediately(createWrittenTestLogRecord({ message: "first" }));

            expect(existsSync(joinPath(temporaryDirectory, "nested"))).toBe(true);
        });
    });

    describe("level + bubble defaults", () => {
        test("inherits AbstractTransport defaults — DEBUG minimum and bubble: true", () => {
            const transport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            expect(transport.minimumLevel).toBe(LogLevel.DEBUG);
            expect(transport.bubble).toBe(true);
        });
    });

    describe("close", () => {
        test("releases the write stream so subsequent close() calls are safe no-ops", async () => {
            const transport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            await transport.handle(createWrittenTestLogRecord({ message: "x" }));
            await transport.close();

            // A second close must not throw — graceful shutdown may run twice
            // when both manual and signal-driven paths fire.
            await expect(transport.close()).resolves.toBeUndefined();
        });
    });

    describe("path getter", () => {
        test("exposes the absolute path so callers can introspect the destination", () => {
            const transport = new FileTransport({
                absolutePath: logFilePath,
                formatter: new JsonFormatter(),
            });

            expect(transport.path).toBe(logFilePath);
        });
    });
});
