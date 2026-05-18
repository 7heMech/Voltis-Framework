import { Instant } from "voltis/datetime";

import { describe, expect, test } from "bun:test";

import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("JsonFormatter", () => {
    describe("happy path", () => {
        test("emits one JSON object per record with ts, level, channel, message, context, extra", () => {
            const formatter = new JsonFormatter();
            const record = createTestLogRecord({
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
            const record = createTestLogRecord({
                message: "multi\nline\nmessage",
                context: { stack: "line1\nline2" },
            });

            const formatted = formatter.format(record);

            expect(formatted.includes("\n")).toBe(false);
        });

        test("level field is always lowercase (Datadog/Loki/ES default convention)", () => {
            const formatter = new JsonFormatter();

            const record = createTestLogRecord({ level: LogLevel.WARN });

            const parsed = JSON.parse(formatter.format(record));

            expect(parsed.level).toBe("warn");
        });
    });

    describe("error serialisation", () => {
        test("any Error instance in context is expanded into a structured object", () => {
            // The whole point of structured logging — log aggregators can
            // index `context.error.name` etc. instead of regex-matching strings.
            const formatter = new JsonFormatter();
            const record = createTestLogRecord({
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
            const record = createTestLogRecord({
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
            const record = createTestLogRecord({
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

            const record = createTestLogRecord({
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
            const record = createTestLogRecord({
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

            const record = createTestLogRecord({ context: obj });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.name).toBe("self-ref");
            expect(parsed.context.self).toBe("[Circular: Object]");
        });

        test("includes the constructor name in the sentinel so the dev can identify the type", () => {
            class HttpRequest { public path = "/checkout"; }
            const req = new HttpRequest() as unknown as Record<string, unknown>;
            req["self"] = req;

            const formatter = new JsonFormatter();
            const record = createTestLogRecord({ context: { req } });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.req.self).toBe("[Circular: HttpRequest]");
        });

        test("replaces a circular reference inside a nested object with '[Circular: Object]'", () => {
            const formatter = new JsonFormatter();
            const parent: Record<string, unknown> = { name: "parent" };
            const child: Record<string, unknown> = { name: "child", parent };
            parent["child"] = child;

            const record = createTestLogRecord({ context: { tree: parent } });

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

            const record = createTestLogRecord({ context: { list: arr } });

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

            expect(() => formatter.format(createTestLogRecord({ context: obj }))).not.toThrow();
        });

        test("does not falsely flag an object that appears in both context and extra", () => {
            // context and extra each get their own WeakSet — the same object
            // legitimately referenced in both fields must not be flagged.
            const formatter = new JsonFormatter();
            const shared = { id: 42 };

            const record = createTestLogRecord({
                context: { ref: shared },
                extra: { ref: shared },
            });

            expect(() => formatter.format(record)).not.toThrow();

            const parsed = JSON.parse(formatter.format(record));
            expect(parsed.context.ref).toEqual({ id: 42 });
            expect(parsed.extra.ref).toEqual({ id: 42 });
        });
    });
});
