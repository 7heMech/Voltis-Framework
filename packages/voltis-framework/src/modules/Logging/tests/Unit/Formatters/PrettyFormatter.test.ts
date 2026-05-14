import { Instant } from "voltis/datetime";

import { describe, expect, test } from "bun:test";

import { PrettyFormatter } from "@voltis/modules/Logging/Formatters/PrettyFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Strip ANSI escape sequences from a chalk-coloured string. Chalk auto-detects
 * colour support so the test runner sometimes gets an unstyled string and
 * sometimes does not — stripping makes assertions deterministic across
 * environments (TTY vs non-TTY, CI vs local).
 */
function stripAnsiEscapeSequences(value: string): string
{
    // Matches all CSI/SGR escape sequences chalk produces.
    return value.replace(/\u001B\[[0-9;]*[a-zA-Z]/gu, "");
}

describe("PrettyFormatter", () => {
    describe("default rendering", () => {
        test("emits a single header line with timestamp, brand, padded channel, level, and message", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createTestLogRecord({
                level: LogLevel.INFO,
                channel: "Server",
                message: "HTTP server started on 0.0.0.0:80",
                timestamp: Instant.fromIso("2026-05-01T08:36:03.638Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toBe(
                "2026-05-01T08:36:03.638Z [Voltis] [Server]       INFO   HTTP server started on 0.0.0.0:80"
            );
        });

        test("default timestampFormat is the human-readable shape (no T/Z, no milliseconds)", () => {
            // The ergonomic terminal default — easier to scan at a glance.
            const formatter = new PrettyFormatter();
            const record = createTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-05-01T08:36:03.638Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("2026-05-01 08:36:03 ")).toBe(true);
        });

        test("inline context block appears on the line below when context is non-empty", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createTestLogRecord({
                level: LogLevel.WARN,
                channel: "Billing",
                message: "Invoice retry exceeded threshold",
                context: { invoiceId: 7, attempt: 3 },
                timestamp: Instant.fromIso("2026-05-01T08:36:04.182Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));
            const lines = stripped.split("\n");

            expect(lines).toHaveLength(2);
            expect(lines[1]).toBe('  context={ invoiceId=7, attempt=3 }');
        });

        test("string values in inline context are JSON-quoted to preserve whitespace and reserved chars", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createTestLogRecord({
                context: { path: "/users/42", note: "has space" },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toContain('path="/users/42"');
            expect(stripped).toContain('note="has space"');
        });

        test("omits the inline context line when both context and extra are empty", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createTestLogRecord({ context: {}, extra: {} });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.split("\n")).toHaveLength(1);
        });

        test("renders extra alongside context when extra has fields", () => {
            // Processors push into `extra`; these must appear in the inline
            // summary so operators can correlate without parsing the JSON file.
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createTestLogRecord({
                context: { userId: 5 },
                extra: { env: "production" },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));
            const inlineLine = stripped.split("\n")[1];

            expect(inlineLine).toContain("context={ userId=5 }");
            expect(inlineLine).toContain('extra={ env="production" }');
        });
    });

    describe("brand and channel column", () => {
        test("brand: null suppresses the brand entirely", () => {
            const formatter = new PrettyFormatter({ brand: null, timestampFormat: "iso" });
            const record = createTestLogRecord({
                channel: "X",
                message: "no-brand",
                timestamp: Instant.fromIso("2026-05-01T08:36:03.638Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.includes("[Voltis]")).toBe(false);
            expect(stripped).toContain("[X]");
            expect(stripped).toContain("no-brand");
        });

        test("custom brand replaces the default", () => {
            const formatter = new PrettyFormatter({ brand: "[my-app]", timestampFormat: "iso" });
            const record = createTestLogRecord({ channel: "X", message: "branded" });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toContain("[my-app]");
            expect(stripped.includes("[Voltis]")).toBe(false);
        });

        test("channelColumnWidth pads short channel names so the level column stays aligned", () => {
            const formatter = new PrettyFormatter({
                channelColumnWidth: 16,
                timestampFormat: "iso",
            });
            const record = createTestLogRecord({ channel: "X", message: "padded" });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            // "[X]" + padding = 18 chars (16 + the 2 brackets the formatter
            // adds); the next character after that segment must be a space.
            const channelSegmentIndex = stripped.indexOf("[X]");
            expect(channelSegmentIndex).toBeGreaterThan(-1);
            // After "[X]" there should be at least 14 spaces of padding before
            // the next segment starts. We just check the level appears later.
            const channelToLevelDistance = stripped.indexOf("INFO") - channelSegmentIndex;
            expect(channelToLevelDistance).toBeGreaterThanOrEqual(16);
        });
    });

    describe("custom timestamp", () => {
        test("renderTimestamp option overrides the default ISO/human renderer", () => {
            const formatter = new PrettyFormatter({
                renderTimestamp: () => "FAKE_TS",
            });
            const record = createTestLogRecord({});

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("FAKE_TS ")).toBe(true);
        });
    });

    describe("exception block", () => {
        test("renders a multi-line stack trace below the header when context.error is an Error", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const error = new Error("payment declined");
            const record = createTestLogRecord({
                level: LogLevel.ERROR,
                context: { error: error },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));
            const lines = stripped.split("\n");

            // First line: header. Subsequent lines: indented stack frames.
            expect(lines[0]).toContain("ERROR");
            expect(lines.some((line) => line.includes("Error: payment declined"))).toBe(true);
            expect(lines.some((line) => line.trim().startsWith("at "))).toBe(true);
        });

        test("excludes the error from the inline context summary so it is not duplicated", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createTestLogRecord({
                context: { error: new Error("boom"), invoiceId: 7 },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            // The inline context line must include invoiceId but NOT the
            // word "error" as a kvp — the error is rendered separately below.
            const lines = stripped.split("\n");
            const inlineLine = lines[1];
            expect(inlineLine).toBeDefined();
            expect(inlineLine).toContain("invoiceId=7");
            expect(inlineLine?.startsWith("  context={")).toBe(true);
            expect(inlineLine?.includes("error=")).toBe(false);
        });

        test("does not render an exception block when context.error is not an Error instance", () => {
            // Userland might put a plain string under `error` by accident — we
            // do not crash, we just render it inline as ordinary context.
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createTestLogRecord({
                context: { error: "not an actual error instance" },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));
            const lines = stripped.split("\n");

            expect(lines.some((line) => line.trim().startsWith("at "))).toBe(false);
        });
    });
});
