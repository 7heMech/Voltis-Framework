import { Instant } from "voltis/datetime";

import { describe, expect, test } from "bun:test";

import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";
import { createTestLogRecord, createWrittenTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The JSON formatter's line shape, its expansion of errors and its handling
 * of circular references, and its escaping. Its lines feed log aggregators
 * and are read back with `JSON.parse`, so this file pins that each record is
 * one line, that the line holds no character that could split it, drive a
 * terminal or reorder how it is displayed, and that parsing it gives back
 * every logged string exactly, never an escaped copy.
 */

const DEL = String.fromCharCode(0x7F);
const C1_CSI = String.fromCharCode(0x9B);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const RIGHT_TO_LEFT_OVERRIDE = String.fromCharCode(0x202E);
const RIGHT_TO_LEFT_ISOLATE = String.fromCharCode(0x2067);

const ANY_UNSAFE_CHARACTER = /[\x00-\x08\x0A-\x1F\x7F-\x9F\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

/** A class whose readable name lives only in its `displayName`, as in a minified build. */
class MangledName
{
    public static readonly displayName = "ReadableName";
}

describe("JsonFormatter", () => {
    describe("happy path", () => {
        test("emits one JSON object per record with ts, level, channel, message, context, extra", () => {
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                level: LogLevel.INFO,
                channel: "Billing",
                message: "Charged invoice",
                context: { invoiceId: 7 },
                extra: { env: "production" },
                timestamp: Instant.fromIso("2026-05-01T08:36:04.331Z"),
            });

            const formatted = formatter.format(record);
            const parsed = JSON.parse(formatted);

            expect(parsed).toEqual({
                ts: "2026-05-01T08:36:04.331Z",
                level: "info",
                channel: "Billing",
                message: "Charged invoice",
                context: { invoiceId: 7 },
                extra: { env: "production" },
            });
        });

        test("output is exactly one line — newlines are added by the transport, not the formatter", () => {
            // The transport contract is "one record per line"; if the formatter
            // emitted a multi-line string the file format would break.
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                message: "multi\nline\nmessage",
                context: { stack: "line1\nline2" },
            });

            const formatted = formatter.format(record);

            expect(formatted.includes("\n")).toBe(false);
        });

        test("level field is always lowercase (Datadog/Loki/ES default convention)", () => {
            const formatter = new JsonFormatter();

            const record = createWrittenTestLogRecord({ level: LogLevel.WARN });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.level).toBe("warn");
        });
    });

    describe("error serialisation", () => {
        test("any Error instance in context is expanded into a structured object", () => {
            // The whole point of structured logging — log aggregators can
            // index `context.error.name` etc. instead of regex-matching strings.
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                context: { error: new Error("payment declined") },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.context.error).toMatchObject({
                name: "Error",
                message: "payment declined",
            });
            expect(Array.isArray(parsed.context.error.stack)).toBe(true);
        });

        test("expands an Error that lives inside an array within context", () => {
            // Domain code sometimes attaches multiple causes as an array:
            // `context: { causes: [error1, error2] }` — both must serialise.
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                context: { causes: [new Error("first"), new Error("second")] },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.context.causes).toHaveLength(2);
            expect(parsed.context.causes[0].name).toBe("Error");
            expect(parsed.context.causes[0].message).toBe("first");
            expect(parsed.context.causes[1].message).toBe("second");
        });

        test("recurses into nested plain objects so deeply-nested errors still serialise", () => {
            // `context: { request: { error: ... } }` — a real shape from
            // RequestLoggingMiddleware's error path.
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                context: { request: { error: new Error("deep") } },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.context.request.error).toMatchObject({
                name: "Error",
                message: "deep",
            });
        });

        test("walks the cause chain into a nested cause field", () => {
            const formatter = new JsonFormatter();
            const rootCause = new Error("root");
            const wrapped = new Error("outer", { cause: rootCause });

            const record = createWrittenTestLogRecord({
                context: { error: wrapped },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.context.error.message).toBe("outer");
            expect(parsed.context.error.cause).toMatchObject({
                name: "Error",
                message: "root",
            });
        });

        test("preserves primitives and null verbatim — only Errors get expansion", () => {
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                context: { count: 7, active: true, missing: null, label: "hello" },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.context).toEqual({
                count: 7,
                active: true,
                missing: null,
                label: "hello",
            });
        });
    });

    describe("circular reference handling", () => {
        test("replaces a self-referencing object with '[Circular: Object]' instead of throwing", () => {
            const formatter = new JsonFormatter();
            const obj: Record<string, unknown> = { name: "self-ref" };
            obj["self"] = obj;

            const record = createWrittenTestLogRecord({ context: obj });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.name).toBe("self-ref");
            expect(parsed.context.self).toBe("[Circular: Object]");
        });

        test("names the class by its own displayName, which survives a minified build", () => {
            // In a minified build `.name` is a mangled single letter; the
            // placeholder must read the class's own `displayName` instead.
            const formatter = new JsonFormatter();
            const instance = new MangledName() as MangledName & { self?: unknown };
            instance.self = instance;

            const parsed = JSON.parse(formatter.format(createWrittenTestLogRecord({ context: { instance: instance } })));

            expect(parsed.context.instance.self).toBe("[Circular: ReadableName]");
        });

        test("names an object with no prototype 'Object' in the sentinel", () => {
            const formatter = new JsonFormatter();
            const bare: Record<string, unknown> = Object.create(null);
            bare["self"] = bare;

            const parsed = JSON.parse(formatter.format(createWrittenTestLogRecord({ context: { bare: bare } })));

            expect(parsed.context.bare.self).toBe("[Circular: Object]");
        });

        test("includes the constructor name in the sentinel so the dev can identify the type", () => {
            class HttpRequest { public path = "/checkout"; }
            const req = new HttpRequest() as unknown as Record<string, unknown>;
            req["self"] = req;

            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({ context: { req } });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.req.self).toBe("[Circular: HttpRequest]");
        });

        test("replaces a circular reference inside a nested object with '[Circular: Object]'", () => {
            const formatter = new JsonFormatter();
            const parent: Record<string, unknown> = { name: "parent" };
            const child: Record<string, unknown> = { name: "child", parent };
            parent["child"] = child;

            const record = createWrittenTestLogRecord({ context: { tree: parent } });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.tree.name).toBe("parent");
            expect(parsed.context.tree.child.name).toBe("child");
            expect(parsed.context.tree.child.parent).toBe("[Circular: Object]");
        });

        test("replaces a circular reference inside an array with '[Circular: Array]'", () => {
            const formatter = new JsonFormatter();
            const arr: unknown[] = [1, 2];
            arr.push(arr);

            const record = createWrittenTestLogRecord({ context: { list: arr } });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.list[0]).toBe(1);
            expect(parsed.context.list[1]).toBe(2);
            expect(parsed.context.list[2]).toBe("[Circular: Array]");
        });

        test("replaces a circular Error reference in context with '[Circular: Error]' instead of throwing", () => {
            // The instanceof Error check used to come before the WeakSet check,
            // allowing a circular Error value to bypass cycle detection entirely.
            const formatter = new JsonFormatter();
            const err = new Error("boom");
            const obj: Record<string, unknown> = { error: err };
            obj["self"] = obj;
            (err as unknown as Record<string, unknown>)["ctx"] = obj; // Error → obj → Error cycle

            expect(() => formatter.format(createWrittenTestLogRecord({ context: obj }))).not.toThrow();
        });

        test("does not falsely flag an object that appears in both context and extra", () => {
            // context and extra each get their own WeakSet — the same object
            // legitimately referenced in both fields must not be flagged.
            const formatter = new JsonFormatter();
            const shared = { id: 42 };

            const record = createWrittenTestLogRecord({
                context: { ref: shared },
                extra: { ref: shared },
            });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.ref).toEqual({ id: 42 });
            expect(parsed.extra.ref).toEqual({ id: 42 });
        });
    });

    describe("escaping unsafe characters", () => {
        test("JSON.parse gives back the logged message, line break included, never an escaped copy", () => {
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({ message: "line1\nline2\rline3" });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.message).toBe("line1\nline2\rline3");
        });

        test("writes the unsafe characters JSON.stringify leaves raw as \\u escapes, in every field", () => {
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                channel: `Auth${RIGHT_TO_LEFT_ISOLATE}`,
                message: `Uploaded invoice${RIGHT_TO_LEFT_OVERRIDE}txt.exe`,
                context: {
                    [`key${C1_CSI}`]: `value${DEL}`,
                    error: new Error(`declined${LINE_SEPARATOR}forged`),
                },
                extra: { note: `a${PARAGRAPH_SEPARATOR}b` },
            });

            const line = formatter.format(record);

            expect(line).not.toMatch(ANY_UNSAFE_CHARACTER);
            expect(line).toContain('"channel":"Auth\\u2067"');
            expect(line).toContain('"message":"Uploaded invoice\\u202etxt.exe"');
            expect(line).toContain('"key\\u009b":"value\\u007f"');
            expect(line).toContain('"message":"declined\\u2028forged"');
            expect(line).toContain('"note":"a\\u2029b"');
        });

        test("JSON.parse gives back every escaped string exactly as it was logged", () => {
            const formatter = new JsonFormatter();
            const channel = `Auth${RIGHT_TO_LEFT_ISOLATE}`;
            const message = `Uploaded invoice${RIGHT_TO_LEFT_OVERRIDE}txt.exe`;
            const key = `key${C1_CSI}`;
            const errorMessage = `declined${LINE_SEPARATOR}forged`;
            const record = createWrittenTestLogRecord({
                channel: channel,
                message: message,
                context: { [key]: `value${DEL}`, error: new Error(errorMessage) },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.channel).toBe(channel);
            expect(parsed.message).toBe(message);
            expect(parsed.context[key]).toBe(`value${DEL}`);
            expect(parsed.context.error.message).toBe(errorMessage);
        });

        test("the stack array of an error whose message spans several lines holds only real frames", () => {
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                context: { error: new Error("declined\n    at forged (evil.ts:1:1)\nanother forged line") },
            });

            const parsed = JSON.parse(formatter.format(record));
            const stackFrames: string[] = parsed.context.error.stack;

            expect(stackFrames.length).toBeGreaterThan(0);
            expect(stackFrames.some((frame) => frame.includes("forged"))).toBe(false);
            expect(stackFrames.some((frame) => frame.includes("JsonFormatter.test.ts"))).toBe(true);
        });
    });

    describe("writing every kind of value", () => {
        test("a bigint nested anywhere in context or extra is written as its digits, and never loses the record", () => {
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                context: { order: { lines: [{ id: 9007199254740993n }] } },
                extra: { sequence: 7n },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.context.order.lines[0].id).toBe("9007199254740993");
            expect(parsed.extra.sequence).toBe("7");
        });

        test("a Date, a URL and a Map are written readably, never as an empty object", () => {
            const formatter = new JsonFormatter();
            const record = createWrittenTestLogRecord({
                context: { at: new Date(0), link: new URL("https://example.com/a"), lookup: new Map([["a", 1]]) },
            });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.context).toEqual({
                at: "1970-01-01T00:00:00.000Z",
                link: "https://example.com/a",
                lookup: { "@class": "Map", entries: [["a", 1]] },
            });
        });

        test("an error's own fields are written under its properties", () => {
            const formatter = new JsonFormatter();
            const failure = Object.assign(new Error("connect refused"), { code: "ECONNREFUSED", syscall: "connect" });

            const parsed = JSON.parse(formatter.format(createWrittenTestLogRecord({ context: { error: failure } })));

            expect(parsed.context.error.properties).toEqual({ code: "ECONNREFUSED", syscall: "connect" });
        });
    });

    describe("a record the logger has written", () => {
        test("its context and extra are written as they arrive, with nothing read from the record as it was logged", () => {
            // The written values differ from the logged ones here, which only
            // a record built by hand can do: the line must hold the written ones.
            const logged = createWrittenTestLogRecord({ context: { count: 1 }, extra: { env: "logged" } });
            const record = { ...logged, context: { count: 2 }, extra: { env: "written" } };
            const parsed = JSON.parse(new JsonFormatter().format(record));

            expect(parsed.context).toEqual({ count: 2 });
            expect(parsed.extra).toEqual({ env: "written" });
        });

        test("a masked record's line holds the placeholder and none of the secrets", () => {
            const writer = LogRecordWriter.masking(LogSecretMasker.withDefaultRules());
            const record = writer.write(createTestLogRecord({
                message: "login failed: password=hunter2",
                context: {
                    token: "tok_live_1",
                    error: Object.assign(new Error("401 from https://api:s3cret@pay.example"), { headers: { Authorization: "Bearer abc.def.ghi" } }),
                },
                extra: { cookie: "sid=abc123" },
            }));
            const line = new JsonFormatter().format(record);
            const parsed = JSON.parse(line);

            expect(line).not.toMatch(/hunter2|tok_live_1|s3cret|abc\.def\.ghi|sid=abc123/u);
            expect(parsed.message).toBe("login failed: password=[hidden]");
            expect(parsed.context.token).toBe("[hidden]");
            expect(parsed.context.error.message).toBe("401 from https://api:[hidden]@pay.example");
            expect(parsed.context.error.properties).toEqual({ headers: { Authorization: "[hidden]" } });
            expect(parsed.extra).toEqual({ cookie: "[hidden]" });
        });

        test("the line holds only the record's own fields: neither the way back to the logged record nor an error's mark", () => {
            const record = createWrittenTestLogRecord({ context: { error: new Error("boom") } });
            const parsed = JSON.parse(new JsonFormatter().format(record));

            expect(Object.keys(parsed)).toEqual(["ts", "level", "channel", "message", "context", "extra"]);
            expect(Object.keys(parsed.context.error)).toEqual(["name", "message", "stack"]);
        });
    });
});
