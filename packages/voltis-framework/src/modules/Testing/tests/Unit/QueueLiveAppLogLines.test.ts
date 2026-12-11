import { describe, expect, test } from "bun:test";

import { QueueLiveApp } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * How the live queue suites read what a spawned worker logged. A reader
 * that parsed a line still being written would fail a case at random, and
 * one that missed standard error would miss every warning, which the
 * console transport writes there.
 */

/** One JSON log line, as the console transport writes it. */
function logLine(channel: string, message: string, context: Readonly<Record<string, unknown>> = {}): string
{
    return JSON.stringify({ ts: "2026-11-12T09:00:00.000Z", level: "info", channel: channel, message: message, context: context });
}

describe("QueueLiveApp.logLinesOf()", () =>
{
    test("reads standard output's records, then standard error's, in the order each was written", () =>
    {
        const lines = QueueLiveApp.logLinesOf({
            standardOutput: `${logLine("Queue", "first")}\n${logLine("Console", "second")}\n`,
            standardError: `${logLine("Queue", "a warning")}\n`,
        });

        expect(lines.map((line) => line.message)).toEqual(["first", "second", "a warning"]);
        expect(lines[0]).toMatchObject({ channel: "Queue", level: "info", context: {} });
    });

    test("leaves a last line still being written for a later read, rather than failing to parse it", () =>
    {
        const lines = QueueLiveApp.logLinesOf({
            standardOutput: `${logLine("Queue", "complete")}\n{"ts":"2026-11-12T09:00:0`,
            standardError: "",
        });

        expect(lines.map((line) => line.message)).toEqual(["complete"]);
    });

    test("passes over text and JSON that is not a log record", () =>
    {
        const lines = QueueLiveApp.logLinesOf({
            standardOutput: `plain text\n{"noteFile":"x"}\n${logLine("Queue", "kept")}\n\n`,
            standardError: "[Voltis][Queue] a kill line\n",
        });

        expect(lines.map((line) => line.message)).toEqual(["kept"]);
    });
});

describe("QueueLiveApp.workerIdOf()", () =>
{
    test("reads the worker id from the line a worker logs once it is taking jobs", () =>
    {
        const workerId = QueueLiveApp.workerIdOf({
            pid: 4242,
            standardOutput: `${logLine("Queue", QueueLiveApp.WORKER_READY_LINE, { worker: "host:4242:0197c0ffee42" })}\n`,
            standardError: "",
        });

        expect(workerId).toBe("host:4242:0197c0ffee42");
    });

    test("fails naming the process when no ready line carries a worker id", () =>
    {
        expect(() => QueueLiveApp.workerIdOf({ pid: 4242, standardOutput: `${logLine("Queue", "other")}\n`, standardError: "" }))
            .toThrow("The worker (pid 4242) logged no worker id with its ready line.");
    });
});
