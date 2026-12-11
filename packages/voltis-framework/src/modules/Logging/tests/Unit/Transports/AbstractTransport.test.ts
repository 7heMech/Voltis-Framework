import { describe, expect, test } from "bun:test";

import type { FormatterContract } from "#voltis/modules/Logging/Contracts/FormatterContract";
import { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { AbstractTransport } from "#voltis/modules/Logging/Transports/AbstractTransport";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";
import { createWrittenTestLogRecord } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The shared base every built-in transport extends: its defaults, its
 * hand-off from formatter to write, and the one escaping rule it applies.
 * A formatter that escapes its own output must receive each record exactly
 * as logged, or its JSON would hold doubly escaped text; any other formatter
 * must receive a record whose message is already escaped, or a userland
 * formatter could write an injected line break raw. This file pins both
 * sides of that rule for a record from the queue and for one written
 * immediately, and that the answer a subclass gives for an immediate write
 * is the answer the transport gives the logger.
 */

const RIGHT_TO_LEFT_OVERRIDE = String.fromCharCode(0x202E);

/** A formatter that writes the message as it receives it and escapes nothing itself. */
class StubFormatter implements FormatterContract
{
    public readonly escapesUnsafeCharacters: boolean = false;

    public format(record: WrittenLogRecord): string
    {
        return `${record.levelName}|${record.message}`;
    }
}

/** The same output, from a formatter that declares it escapes its own output. */
class EscapingStubFormatter implements FormatterContract
{
    public readonly escapesUnsafeCharacters: boolean = true;

    public format(record: WrittenLogRecord): string
    {
        return `${record.levelName}|${record.message}`;
    }
}

class TestTransport extends AbstractTransport
{
    public immediateWriteAnswer: ImmediateWriteOutcome = ImmediateWriteOutcome.Written;
    public readonly asyncWrites: Array<{ record: WrittenLogRecord; line: string }> = [];
    public readonly immediateWrites: Array<{ record: WrittenLogRecord; line: string }> = [];

    protected override writeFormattedRecord(record: WrittenLogRecord, formattedLine: string): Promise<void>
    {
        this.asyncWrites.push({ record: record, line: formattedLine });
        return Promise.resolve();
    }

    protected override writeFormattedRecordImmediately(
        record: WrittenLogRecord,
        formattedLine: string
    ): ImmediateWriteOutcome
    {
        this.immediateWrites.push({ record: record, line: formattedLine });

        return this.immediateWriteAnswer;
    }
}

describe("AbstractTransport", () => {
    describe("defaults", () => {
        test("defaults minimumLevel to DEBUG so all records reach the transport unless gated higher", () => {
            // Per-transport gates default to "accept everything"; the global
            // Logger level filters first, then transports can be stricter.
            const transport = new TestTransport({ formatter: new StubFormatter() });

            expect(transport.minimumLevel).toBe(LogLevel.DEBUG);
        });

        test("defaults bubble to true so multiple transports normally fan out independently", () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });

            expect(transport.bubble).toBe(true);
        });

        test("respects an explicit minimumLevel override", () => {
            const transport = new TestTransport({
                formatter: new StubFormatter(),
                minimumLevel: LogLevel.WARN,
            });

            expect(transport.minimumLevel).toBe(LogLevel.WARN);
        });

        test("respects an explicit bubble: false override", () => {
            const transport = new TestTransport({
                formatter: new StubFormatter(),
                bubble: false,
            });

            expect(transport.bubble).toBe(false);
        });
    });

    describe("handle and writeImmediately", () => {
        test("handle formats the record and forwards the line to writeFormattedRecord", async () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({ message: "async-path" });

            await transport.handle(record);

            expect(transport.asyncWrites).toHaveLength(1);
            expect(transport.asyncWrites[0]?.line).toBe("INFO|async-path");
        });

        test("writeImmediately formats the record and forwards the line to writeFormattedRecordImmediately", () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({ message: "immediate-path" });

            transport.writeImmediately(record);

            expect(transport.immediateWrites).toHaveLength(1);
            expect(transport.immediateWrites[0]?.line).toBe("INFO|immediate-path");
        });

        test.each([
            ImmediateWriteOutcome.Written,
            ImmediateWriteOutcome.NotWritten,
        ])("writeImmediately answers '%s' when that is what the subclass's write answered", (subclassAnswer) => {
            // The logger counts a record as written, or queues it for
            // handle(), on this answer alone, so the base must hand it on
            // as it is and never substitute one of its own.
            const transport = new TestTransport({ formatter: new StubFormatter() });
            transport.immediateWriteAnswer = subclassAnswer;

            expect(transport.writeImmediately(createWrittenTestLogRecord())).toBe(subclassAnswer);
        });

        test("flush and close return resolved promises by default", async () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });

            // Default no-ops are correct for transports that don't hold
            // long-lived I/O — the hook exists so subclasses (FileTransport)
            // can release handles in a graceful shutdown.
            await expect(transport.flush()).resolves.toBeUndefined();
            await expect(transport.close()).resolves.toBeUndefined();
        });
    });

    describe("log injection defence, for a formatter that does not escape its own output", () => {
        test("handle sanitises injected newlines in record.message before the formatter sees it", async () => {
            // A user-controlled value flows into the message — without sanitisation
            // the second line would be written as a forged log entry.
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({
                message: "login failed\n2026-05-08 10:00:00 admin promoted user 1",
            });

            await transport.handle(record);

            expect(transport.asyncWrites[0]?.line).toBe(
                "INFO|login failed\\n2026-05-08 10:00:00 admin promoted user 1"
            );
            expect(transport.asyncWrites[0]?.line).not.toContain("\n");
        });

        test("writeImmediately sanitises injected newlines for a fatal or startup record too", () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({ message: "boot\rfaked" });

            transport.writeImmediately(record);

            expect(transport.immediateWrites[0]?.line).toBe("INFO|boot\\rfaked");
        });

        test("handle escapes a bidi override in record.message before the formatter sees it", async () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({ message: `invoice${RIGHT_TO_LEFT_OVERRIDE}txt.exe` });

            await transport.handle(record);

            expect(transport.asyncWrites[0]?.line).toBe("INFO|invoice\\u202etxt.exe");
        });

        test("does not mutate the caller's original WrittenLogRecord", async () => {
            // Sanitisation must be non-destructive — processors and other
            // transports later in the fan-out must still see the original
            // message exactly as the developer dispatched it.
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const originalMessage = "before\nafter";
            const record = createWrittenTestLogRecord({ message: originalMessage });

            await transport.handle(record);

            expect(record.message).toBe(originalMessage);
        });

        test("returns the same record reference when the message contains no unsafe characters", async () => {
            // Cheap fast-path — no allocation on the common case where the
            // developer never interpolated user input that needs escaping.
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({ message: "all good here" });

            await transport.handle(record);

            expect(transport.asyncWrites[0]?.record).toBe(record);
        });
    });

    describe("a formatter that escapes its own output", () => {
        test("handle hands it the record unchanged, unsafe message included", async () => {
            // The formatter is trusted to escape every field itself; escaping
            // the message first would leave an already escaped copy in, say,
            // a JSON line, which then no longer parses back to the message.
            const transport = new TestTransport({ formatter: new EscapingStubFormatter() });
            const record = createWrittenTestLogRecord({ message: "login failed\nforged line" });

            await transport.handle(record);

            expect(transport.asyncWrites[0]?.record).toBe(record);
            expect(transport.asyncWrites[0]?.line).toBe("INFO|login failed\nforged line");
        });

        test("writeImmediately hands it the record unchanged too", () => {
            const transport = new TestTransport({ formatter: new EscapingStubFormatter() });
            const record = createWrittenTestLogRecord({ message: "boot\rfaked" });

            transport.writeImmediately(record);

            expect(transport.immediateWrites[0]?.record).toBe(record);
            expect(transport.immediateWrites[0]?.line).toBe("INFO|boot\rfaked");
        });
    });

    describe("the written record a transport is handed", () => {
        test("the copy made to escape the message still reaches the record as it was logged, and holds the same context and extra", async () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({ message: "line one\nline two", context: { orderId: 7 }, extra: { env: "test" } });

            await transport.handle(record);
            transport.writeImmediately(record);

            for (const written of [transport.asyncWrites[0]?.record, transport.immediateWrites[0]?.record])
            {
                expect(written).not.toBe(record);
                expect(written?.message).toBe("line one\\nline two");
                expect(written?.asLogged()).toBe(record.asLogged());
                expect(written?.context).toBe(record.context);
                expect(written?.extra).toBe(record.extra);
            }
        });

        test("a record whose message needs no escaping is handed on as the very same record", async () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createWrittenTestLogRecord({ message: "nothing to escape" });

            await transport.handle(record);

            expect(transport.asyncWrites[0]?.record).toBe(record);
        });
    });
});
