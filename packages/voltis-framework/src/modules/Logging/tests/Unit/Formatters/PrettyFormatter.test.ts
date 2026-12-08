import chalk from "chalk";

import { Instant, InvalidZoneError } from "voltis/datetime";
import type { IanaTimeZone } from "voltis/datetime";

import { describe, expect, test } from "bun:test";

import { PrettyFormatter } from "@voltis/modules/Logging/Formatters/PrettyFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";
import { createTestLogRecord, createWrittenTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The terminal formatter's layout, timestamps, colours and exception block,
 * and the escaping that keeps it safe to show any logged string. The pretty
 * format is what a developer watches in a terminal, so a field that wrote an
 * injected line break or ANSI escape raw could forge a log line or rewrite
 * the screen; this file pins that every field written from the record (the
 * message, the channel, each context and extra key and value, and every
 * error in the exception block) is escaped before chalk colours it.
 */

const ESCAPE = String.fromCharCode(0x1B);
const DEL = String.fromCharCode(0x7F);
const C1_CSI = String.fromCharCode(0x9B);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const RIGHT_TO_LEFT_OVERRIDE = String.fromCharCode(0x202E);

/** A value that would forge a log line and clear the terminal line, if written raw. */
const INJECTED_VALUE = `harmless\n2026-05-08 10:00:00 [Voltis] [Auth]         INFO   forged entry${ESCAPE}[2K`;
const INJECTED_VALUE_ESCAPED = "harmless\\n2026-05-08 10:00:00 [Voltis] [Auth]         INFO   forged entry\\x1b[2K";

/**
 * Each field written from the record: a record that puts a given value
 * there, and how that field writes ESC visibly (a context value is written
 * through `JSON.stringify`, which writes ESC as `\u001b`).
 */
const INJECTABLE_FIELDS: ReadonlyArray<readonly [string, (value: string) => WrittenLogRecord, string]> = [
    ["the message", (value) => createWrittenTestLogRecord({ message: value }), "\\x1b"],
    ["the channel", (value) => createWrittenTestLogRecord({ channel: value }), "\\x1b"],
    ["a context key", (value) => createWrittenTestLogRecord({ context: { [value]: 1 } }), "\\x1b"],
    ["an extra key", (value) => createWrittenTestLogRecord({ extra: { [value]: 1 } }), "\\x1b"],
    ["a context value", (value) => createWrittenTestLogRecord({ context: { note: value } }), "\\u001b"],
    ["an error's message", (value) => createWrittenTestLogRecord({ context: { error: new Error(value) } }), "\\x1b"],
    [
        "an error's name",
        (value) => createWrittenTestLogRecord({ context: { error: Object.assign(new Error("boom"), { name: value }) } }),
        "\\x1b",
    ],
    [
        "a cause's message",
        (value) => createWrittenTestLogRecord({ context: { error: new Error("outer", { cause: new Error(value) }) } }),
        "\\x1b",
    ],
];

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
            const record = createWrittenTestLogRecord({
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
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-05-01T08:36:03.638Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("2026-05-01 08:36:03 ")).toBe(true);
        });

        test("inline context block appears on the line below when context is non-empty", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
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
            const record = createWrittenTestLogRecord({
                context: { path: "/users/42", note: "has space" },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toContain('path="/users/42"');
            expect(stripped).toContain('note="has space"');
        });

        test("omits the inline context line when both context and extra are empty", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({ context: {}, extra: {} });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.split("\n")).toHaveLength(1);
        });

        test("renders extra alongside context when extra has fields", () => {
            // Processors push into `extra`; these must appear in the inline
            // summary so operators can correlate without parsing the JSON file.
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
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
            const record = createWrittenTestLogRecord({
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
            const record = createWrittenTestLogRecord({ channel: "X", message: "branded" });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toContain("[my-app]");
            expect(stripped.includes("[Voltis]")).toBe(false);
        });

        test("channelColumnWidth pads short channel names so the level column stays aligned", () => {
            const formatter = new PrettyFormatter({
                channelColumnWidth: 16,
                timestampFormat: "iso",
            });
            const record = createWrittenTestLogRecord({ channel: "X", message: "padded" });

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
            const record = createWrittenTestLogRecord({});

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("FAKE_TS ")).toBe(true);
        });
    });

    describe("timestampZone — wall-clock zone for the human-readable renderer", () => {
        // Regression: `timestampZone` is the only user-visible feature
        // added to `PrettyFormatter` in the datetime-module PR. Before
        // this block, the test file had zero cases for it — the feature
        // was shipping with no protection against accidental regressions
        // when the formatter is refactored.
        //
        // The four contractual surfaces pinned below match the
        // promises the JSDoc on `PrettyFormatterOptions` makes:
        //   1. Non-UTC zones shift the wall-clock fields.
        //   2. UTC is the default when omitted.
        //   3. `timestampFormat: 'iso'` always emits UTC (wire format
        //      stability for aggregators), regardless of `timestampZone`.
        //   4. An unknown zone surfaces as a thrown `InvalidZoneError`
        //      on `format()` — never silently swallowed and never
        //      rendered as `undefined`/`NaN`/empty.

        test("non-UTC zone shifts the rendered wall-clock time", () => {
            // 2026-03-10T05:30:00Z is 01:30:00 in America/New_York —
            // March 10 falls *after* the second-Sunday-of-March DST
            // boundary (8 March 2026), so NY is on EDT (UTC-4) not
            // EST (UTC-5). The wall-clock value is 01:30 either way
            // in this example (05:30 - 4:00), but the test pins the
            // exact rendered string so a DST regression that flipped
            // the offset to -5:00 would produce 00:30 and fail loud.
            const formatter = new PrettyFormatter({
                timestampZone: "America/New_York" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-03-10T05:30:00.000Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("2026-03-10 01:30:00 ")).toBe(true);
        });

        test("zone shift can cross a calendar-day boundary backwards", () => {
            // 2026-05-01T03:00:00Z in America/New_York (EDT, UTC-4)
            // is 23:00 on 2026-04-30. The rendered date itself must
            // shift back to the previous day — a naive implementation
            // that only adjusted the time fields would print
            // "2026-05-01 23:00:00" which would silently mis-report
            // the calendar day in every log line near midnight UTC.
            const formatter = new PrettyFormatter({
                timestampZone: "America/New_York" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-05-01T03:00:00.000Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("2026-04-30 23:00:00 ")).toBe(true);
        });

        test("DST-active zone honours the summer offset (London BST = UTC+1)", () => {
            // 2026-07-15T10:00:00Z in Europe/London during BST (UTC+1)
            // is 11:00 local. A regression that always applied the
            // standard-time offset would produce 10:00 here.
            const formatter = new PrettyFormatter({
                timestampZone: "Europe/London" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-07-15T10:00:00.000Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("2026-07-15 11:00:00 ")).toBe(true);
        });

        test("UTC is the default when timestampZone is omitted", () => {
            // No `timestampZone` supplied — the renderer must fall back
            // to UTC. A regression that defaulted to the host's local
            // zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`)
            // would break log-aggregator parsing and make CI/local
            // runs disagree on timestamps.
            const formatter = new PrettyFormatter();
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-03-10T05:30:00.000Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            // 05:30 UTC stays 05:30 in the rendered output — no
            // timezone shift applied.
            expect(stripped.startsWith("2026-03-10 05:30:00 ")).toBe(true);
        });

        test("explicit 'UTC' produces identical output to the default", () => {
            // Belt-and-braces against a regression that special-cased
            // the omitted-zone path. Passing `'UTC'` explicitly must
            // travel the same renderer path and produce the same
            // output as omitting the field entirely.
            const formatterOmitted = new PrettyFormatter();
            const formatterExplicit = new PrettyFormatter({
                timestampZone: "UTC" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-03-10T05:30:00.000Z"),
            });

            expect(stripAnsiEscapeSequences(formatterOmitted.format(record)))
                .toBe(stripAnsiEscapeSequences(formatterExplicit.format(record)));
        });

        test("timestampFormat 'iso' always emits UTC regardless of timestampZone", () => {
            // ISO output is the wire format consumed by log aggregators
            // (Datadog, Loki, Splunk, ELK). The JSDoc explicitly promises
            // it stays UTC even when `timestampZone` is set to a local
            // zone, otherwise the aggregator would mis-parse the offset.
            // Both halves of this contract get pinned: the format
            // (must end in `Z`, must contain `T`) and the value (must
            // equal the original UTC instant byte-for-byte).
            const formatter = new PrettyFormatter({
                timestampFormat: "iso",
                timestampZone: "America/New_York" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-03-10T05:30:00.000Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("2026-03-10T05:30:00.000Z ")).toBe(true);
            expect(stripped.includes("01:30")).toBe(false);
        });

        test("renderTimestamp wins over both timestampFormat and timestampZone when supplied", () => {
            // The JSDoc promises `renderTimestamp` is a complete override
            // — supplying it disables both the zone-aware human renderer
            // and the ISO renderer. If a future refactor accidentally
            // re-introduced a zone-aware wrapper around `renderTimestamp`,
            // the formatter would no longer respect a fully custom hook.
            const formatter = new PrettyFormatter({
                renderTimestamp: () => "CUSTOM",
                timestampFormat: "iso",
                timestampZone: "America/New_York" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-03-10T05:30:00.000Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.startsWith("CUSTOM ")).toBe(true);
            expect(stripped.includes("2026-03-10")).toBe(false);
            expect(stripped.includes("01:30")).toBe(false);
        });

        test("unknown zone surfaces as InvalidZoneError on format() — not silently swallowed", () => {
            // This is the silent-bypass canary: if the zone is
            // invalid, `Instant.atZone(zone)` throws on every
            // `format()` call. `AbstractTransport.handle` catches all
            // formatter exceptions and routes them to `console.error`
            // — meaning a misconfigured zone would silently drain
            // every pretty-formatted log record with no application-
            // visible signal. The framework now validates the zone at
            // boot (see LoggerConfigurator) but the formatter's own
            // contract still has to be that it throws *somewhere*
            // (rather than rendering garbage), so a future caller that
            // bypasses LoggerConfigurator still gets a clear failure.
            const formatter = new PrettyFormatter({
                timestampZone: "Definitely/NotReal" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-03-10T05:30:00.000Z"),
            });

            expect(() => formatter.format(record)).toThrow(InvalidZoneError);
        });

        test("construction with an unknown zone does NOT throw — the failure is deferred to format()", () => {
            // Important contract: the formatter constructor must
            // remain side-effect-free w.r.t. the zone. Validating
            // eagerly in the constructor would couple `new PrettyFormatter`
            // to boot order (the global Clock + Intl tables must be
            // ready), and it would also throw inside `LoggerConfigurator`
            // *before* the configurator's own friendly `LoggerError`
            // wrapping had a chance to catch and translate the error.
            // The contract is "store the zone, validate on use."
            expect(() => new PrettyFormatter({
                timestampZone: "Definitely/NotReal" as IanaTimeZone,
            })).not.toThrow();
        });

        test("timestampZone is ignored when timestampFormat is 'iso' — even an invalid one does not throw", () => {
            // The JSDoc promises `timestampZone` is "ignored when
            // timestampFormat is 'iso'". The strong form of that
            // promise is: an *invalid* timestampZone alongside
            // `timestampFormat: 'iso'` must not throw, because the
            // zone is never read. This guards against a future
            // refactor that accidentally consulted the zone even on
            // the ISO path (a common shape-of-bug: "always look up
            // the zone, then branch on format").
            const formatter = new PrettyFormatter({
                timestampFormat: "iso",
                timestampZone: "Definitely/NotReal" as IanaTimeZone,
            });
            const record = createWrittenTestLogRecord({
                channel: "X",
                timestamp: Instant.fromIso("2026-03-10T05:30:00.000Z"),
            });

            expect(() => formatter.format(record)).not.toThrow();
        });
    });

    describe("exception block", () => {
        test("renders a multi-line stack trace below the header when context.error is an Error", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const error = new Error("payment declined");
            const record = createWrittenTestLogRecord({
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
            const record = createWrittenTestLogRecord({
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
            const record = createWrittenTestLogRecord({
                context: { error: "not an actual error instance" },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));
            const lines = stripped.split("\n");

            expect(lines.some((line) => line.trim().startsWith("at "))).toBe(false);
        });
    });

    describe("escaping unsafe characters", () => {
        test.each(INJECTABLE_FIELDS)("an injected line break in %s does not add a line", (_field, recordWith) => {
            // The same record with a harmless value is the baseline: an
            // injected line break must not change how many lines it spans.
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });

            const harmlessLineCount = formatter.format(recordWith("harmless")).split("\n").length;
            const injectedOutput = stripAnsiEscapeSequences(formatter.format(recordWith(INJECTED_VALUE)));

            expect(injectedOutput.split("\n")).toHaveLength(harmlessLineCount);
        });

        test.each(INJECTABLE_FIELDS)("an injected ANSI escape in %s is written as visible text", (_field, recordWith, visibleEscape) => {
            // The stripping helper would also remove a raw `ESC[2K`, so the
            // escaped text must be present, and the raw sequence absent from
            // the unstripped output.
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });

            const output = formatter.format(recordWith(INJECTED_VALUE));

            expect(stripAnsiEscapeSequences(output)).toContain(`forged entry${visibleEscape}[2K`);
            expect(output).not.toContain(`${ESCAPE}[2K`);
        });

        test("writes the whole escaped message on the header line", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({ channel: "Auth", message: INJECTED_VALUE });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.endsWith(`INFO   ${INJECTED_VALUE_ESCAPED}`)).toBe(true);
        });

        test("escapes before chalk colours the line, so chalk's own escapes still reach the terminal", () => {
            // With colour forced on, the warning colour must wrap the escaped
            // text: escaping after colouring would turn chalk's escapes into
            // text too.
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({ level: LogLevel.WARN, message: `alert${ESCAPE}[2K` });
            const previousLevel = chalk.level;
            chalk.level = 1;

            try
            {
                const output = formatter.format(record);

                expect(output).toContain(`${ESCAPE}[33malert\\x1b[2K${ESCAPE}[39m`);
            }
            finally
            {
                chalk.level = previousLevel;
            }
        });

        test("escapes a bidi override and a line separator in the message as \\u escapes", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({ message: `Uploaded invoice${RIGHT_TO_LEFT_OVERRIDE}txt.exe${LINE_SEPARATOR}` });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toContain("Uploaded invoice\\u202etxt.exe\\u2028");
        });

        test("escapes DEL, a C1 control and a bidi override in a context value, which JSON.stringify leaves raw", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
                context: { note: `a${C1_CSI}b${RIGHT_TO_LEFT_OVERRIDE}c${DEL}` },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toContain('note="a\\u009bb\\u202ec\\u007f"');
        });

        test("writes a function, a symbol, undefined and a bigint in context by name, never dropping one", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
                context: { callback: () => 1, token: Symbol("token"), missing: undefined, total: 9007199254740993n },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.split("\n")[1]).toBe(
                '  context={ callback="[Function: callback]", token="Symbol(token)", missing="[undefined]", total="9007199254740993" }'
            );
        });

        test("renders a record with no unsafe characters exactly as written, tab and printable Unicode included", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
                channel: "Shop",
                message: "Commande\tpassée 日本語 🚀 مرحبا",
                context: { city: "Zürich" },
                timestamp: Instant.fromIso("2026-05-01T08:36:03.638Z"),
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toBe(
                "2026-05-01T08:36:03.638Z [Voltis] [Shop]         INFO   Commande\tpassée 日本語 🚀 مرحبا\n"
                + '  context={ city="Zürich" }'
            );
        });
    });

    describe("writing every kind of value", () => {
        test("writes a Date, a Map and a nested bigint in context readably", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
                context: { at: new Date(0), lookup: new Map([["a", 1]]), order: { id: 12n } },
            });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped.split("\n")[1]).toBe(
                '  context={ at="1970-01-01T00:00:00.000Z", lookup={"@class":"Map","entries":[["a",1]]}, order={"id":"12"} }'
            );
        });

        test("writes an error's log details in the exception block", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const failure = Object.assign(new Error("connect refused"), { code: "ECONNREFUSED" });

            const stripped = stripAnsiEscapeSequences(formatter.format(createWrittenTestLogRecord({ context: { error: failure } })));

            expect(stripped).toContain('\n    properties={ code="ECONNREFUSED" }\n');
        });
    });

    describe("every error at the context's top level as a block", () => {
        test("writes an error under another key as a block, its key before its header, and never inline", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
                context: { orderId: 7, previous: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) },
            });

            const lines = stripAnsiEscapeSequences(formatter.format(record)).split("\n");

            expect(lines[1]).toBe("  context={ orderId=7 }");
            expect(lines[2]).toBe("previous=Error: timed out");
            expect(lines[3]).toBe('    properties={ code="ETIMEDOUT" }');
            expect(lines[4]?.startsWith("    at ")).toBe(true);
        });

        test("writes each top-level error as its own block, in the context's order, the one under error unlabelled", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
                context: { error: new Error("charge failed"), rollbackFailure: new Error("refund failed") },
            });

            const lines = stripAnsiEscapeSequences(formatter.format(record)).split("\n");
            const headers = lines.filter((line) => line.startsWith("    ") === false).slice(1);

            expect(headers).toEqual(["Error: charge failed", "rollbackFailure=Error: refund failed"]);
        });

        test("writes an error nested inside an object inline, with the context's other values", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({ context: { attempt: { failure: new Error("nested") } } });

            const lines = stripAnsiEscapeSequences(formatter.format(record)).split("\n");

            expect(lines).toHaveLength(2);
            expect(lines[1]).toContain('attempt={"failure":{"name":"Error","message":"nested"');
        });

        test("escapes a key holding a line break before it labels a block", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({ context: { [`forged\nkey`]: new Error("boom") } });

            const stripped = stripAnsiEscapeSequences(formatter.format(record));

            expect(stripped).toContain("forged\\nkey=Error: boom");
        });
    });

    describe("a record the logger has written", () => {
        test("a plain object that only looks like an error is written inline, never as a block", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const record = createWrittenTestLogRecord({
                context: { report: { name: "Error", message: "boom", stack: ["at forged (evil.ts:1:1)"] } },
            });

            const lines = stripAnsiEscapeSequences(formatter.format(record)).split("\n");

            expect(lines).toHaveLength(2);
            expect(lines[1]).toBe('  context={ report={"name":"Error","message":"boom","stack":["at forged (evil.ts:1:1)"]} }');
        });

        test("a masked error is still written as a block, with its secrets hidden", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const writer = LogRecordWriter.masking(LogSecretMasker.withDefaultRules());
            const record = writer.write(createTestLogRecord({
                context: {
                    orderId: 7,
                    error: Object.assign(new Error("401 from https://api:s3cret@pay.example"), { headers: { Authorization: "Bearer abc.def.ghi" } }),
                },
            }));

            const output = stripAnsiEscapeSequences(formatter.format(record));
            const lines = output.split("\n");

            expect(lines[1]).toBe("  context={ orderId=7 }");
            expect(lines[2]).toBe("Error: 401 from https://api:[hidden]@pay.example");
            expect(lines[3]).toBe('    properties={ headers={"Authorization":"[hidden]"} }');
            expect(lines[4]?.startsWith("    at ")).toBe(true);
            expect(output).not.toMatch(/s3cret|abc\.def\.ghi/u);
        });

        test("a masked record's message, context and extra are written with the placeholder", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const writer = LogRecordWriter.masking(LogSecretMasker.withDefaultRules());
            const record = writer.write(createTestLogRecord({
                message: "login failed: password=hunter2",
                context: { token: "tok_live_1", user: { newPassword: "hunter2", name: "Ada" } },
                extra: { cookie: "sid=abc123" },
            }));

            const lines = stripAnsiEscapeSequences(formatter.format(record)).split("\n");

            expect(lines[0]?.endsWith("login failed: password=[hidden]")).toBe(true);
            expect(lines[1]).toBe(
                '  context={ token="[hidden]", user={"newPassword":"[hidden]","name":"Ada"} } extra={ cookie="[hidden]" }'
            );
        });

        test("its context and extra are written as they arrive, with nothing read from the record as it was logged", () => {
            const formatter = new PrettyFormatter({ timestampFormat: "iso" });
            const logged = createWrittenTestLogRecord({ context: { count: 1 }, extra: { env: "logged" } });
            const record: WrittenLogRecord = { ...logged, context: { count: 2 }, extra: { env: "written" } };

            const lines = stripAnsiEscapeSequences(formatter.format(record)).split("\n");

            expect(lines[1]).toBe('  context={ count=2 } extra={ env="written" }');
        });
    });
});
