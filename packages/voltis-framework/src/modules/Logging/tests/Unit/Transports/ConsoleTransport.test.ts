import { Instant } from "voltis/datetime";

import { afterEach, describe, expect, test } from "bun:test";

import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { ConsoleTransport } from "@voltis/modules/Logging/Transports/ConsoleTransport";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { createWrittenTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

const originalConsoleLog = console.log;
const originalConsoleError = console.error;

describe("ConsoleTransport", () => {
    afterEach(() => {
        console.log = originalConsoleLog;
        console.error = originalConsoleError;
    });

    describe("severity routing (Unix convention)", () => {
        test("writes INFO and below to stdout via console.log", async () => {
            const stdoutWrites: string[] = [];
            const stderrWrites: string[] = [];
            console.log = function(line: string) { stdoutWrites.push(line); };
            console.error = function(line: string) { stderrWrites.push(line); };

            const transport = new ConsoleTransport({ formatter: new JsonFormatter() });

            await transport.handle(createWrittenTestLogRecord({ level: LogLevel.DEBUG, message: "debug-line" }));
            await transport.handle(createWrittenTestLogRecord({ level: LogLevel.INFO,  message: "info-line" }));
            await transport.handle(createWrittenTestLogRecord({ level: LogLevel.NOTICE, message: "notice-line" }));

            expect(stdoutWrites.some((line) => line.includes("debug-line"))).toBe(true);
            expect(stdoutWrites.some((line) => line.includes("info-line"))).toBe(true);
            expect(stdoutWrites.some((line) => line.includes("notice-line"))).toBe(true);
            expect(stderrWrites).toHaveLength(0);
        });

        test("writes WARN and above to stderr via console.error", async () => {
            // Aggregators that scrape stdout vs stderr classify severity from
            // the stream alone — the contract here matters for any operator
            // that treats stderr as "needs attention".
            const stdoutWrites: string[] = [];
            const stderrWrites: string[] = [];
            console.log = function(line: string) { stdoutWrites.push(line); };
            console.error = function(line: string) { stderrWrites.push(line); };

            const transport = new ConsoleTransport({ formatter: new JsonFormatter() });

            await transport.handle(createWrittenTestLogRecord({ level: LogLevel.WARN,  message: "warn-line" }));
            await transport.handle(createWrittenTestLogRecord({ level: LogLevel.ERROR, message: "error-line" }));
            await transport.handle(createWrittenTestLogRecord({ level: LogLevel.FATAL, message: "fatal-line" }));

            expect(stderrWrites.some((line) => line.includes("warn-line"))).toBe(true);
            expect(stderrWrites.some((line) => line.includes("error-line"))).toBe(true);
            expect(stderrWrites.some((line) => line.includes("fatal-line"))).toBe(true);
            expect(stdoutWrites).toHaveLength(0);
        });

        test("writeImmediately routes by severity exactly like the async path, and answers Written", () => {
            // An immediate write is the one fatal() takes — same routing must apply.
            const stdoutWrites: string[] = [];
            const stderrWrites: string[] = [];
            console.log = function(line: string) { stdoutWrites.push(line); };
            console.error = function(line: string) { stderrWrites.push(line); };

            const transport = new ConsoleTransport({ formatter: new JsonFormatter() });

            const infoAnswer = transport.writeImmediately(createWrittenTestLogRecord({ level: LogLevel.INFO, message: "sync-info" }));
            const fatalAnswer = transport.writeImmediately(createWrittenTestLogRecord({ level: LogLevel.FATAL, message: "sync-fatal" }));

            expect(stdoutWrites.some((line) => line.includes("sync-info"))).toBe(true);
            expect(stderrWrites.some((line) => line.includes("sync-fatal"))).toBe(true);
            expect(infoAnswer).toBe(ImmediateWriteOutcome.Written);
            expect(fatalAnswer).toBe(ImmediateWriteOutcome.Written);
        });
    });

    describe("formatter integration", () => {
        test("the line written to the console is the full formatter output", async () => {
            // Sanity check that the transport does not modify the formatter
            // result — formatters own presentation, transports own delivery.
            const stdoutWrites: string[] = [];
            console.log = function(line: string) { stdoutWrites.push(line); };

            const transport = new ConsoleTransport({ formatter: new JsonFormatter() });

            await transport.handle(createWrittenTestLogRecord({
                channel: "Server",
                message: "ready",
                timestamp: Instant.fromIso("2026-05-01T08:36:03.638Z"),
            }));

            const written = stdoutWrites[0];
            expect(written).toBeDefined();
            const parsed = JSON.parse(written!);
            expect(parsed.channel).toBe("Server");
            expect(parsed.message).toBe("ready");
        });
    });
});
