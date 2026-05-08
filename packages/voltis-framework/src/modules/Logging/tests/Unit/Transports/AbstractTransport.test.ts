import { describe, expect, test } from "bun:test";

import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import { AbstractTransport } from "@voltis/modules/Logging/Transports/AbstractTransport";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

class StubFormatter implements FormatterContract
{
    public format(record: LogRecord): string
    {
        return `${record.levelName}|${record.message}`;
    }
}

class TestTransport extends AbstractTransport
{
    public readonly asyncWrites: Array<{ record: LogRecord; line: string }> = [];
    public readonly syncWrites: Array<{ record: LogRecord; line: string }> = [];

    protected override writeFormattedRecord(record: LogRecord, formattedLine: string): Promise<void>
    {
        this.asyncWrites.push({ record: record, line: formattedLine });
        return Promise.resolve();
    }

    protected override writeFormattedRecordSync(record: LogRecord, formattedLine: string): void
    {
        this.syncWrites.push({ record: record, line: formattedLine });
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

    describe("handle and handleSync", () => {
        test("handle formats the record and forwards the line to writeFormattedRecord", async () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createTestLogRecord({ message: "async-path" });

            await transport.handle(record);

            expect(transport.asyncWrites).toHaveLength(1);
            expect(transport.asyncWrites[0]?.line).toBe("INFO|async-path");
        });

        test("handleSync formats the record and forwards the line to writeFormattedRecordSync", () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createTestLogRecord({ message: "sync-path" });

            transport.handleSync(record);

            expect(transport.syncWrites).toHaveLength(1);
            expect(transport.syncWrites[0]?.line).toBe("INFO|sync-path");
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

    describe("log injection defence", () => {
        test("handle sanitises injected newlines in record.message before the formatter sees it", async () => {
            // A user-controlled value flows into the message — without sanitisation
            // the second line would be written as a forged log entry.
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createTestLogRecord({
                message: "login failed\n2026-05-08 10:00:00 admin promoted user 1",
            });

            await transport.handle(record);

            expect(transport.asyncWrites[0]?.line).toBe(
                "INFO|login failed\\n2026-05-08 10:00:00 admin promoted user 1"
            );
            expect(transport.asyncWrites[0]?.line).not.toContain("\n");
        });

        test("handleSync sanitises injected newlines on the synchronous fatal/startup path", () => {
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createTestLogRecord({ message: "boot\rfaked" });

            transport.handleSync(record);

            expect(transport.syncWrites[0]?.line).toBe("INFO|boot\\rfaked");
        });

        test("does not mutate the caller's original LogRecord", async () => {
            // Sanitisation must be non-destructive — processors and other
            // transports later in the fan-out must still see the original
            // message exactly as the developer dispatched it.
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const originalMessage = "before\nafter";
            const record = createTestLogRecord({ message: originalMessage });

            await transport.handle(record);

            expect(record.message).toBe(originalMessage);
        });

        test("returns the same record reference when the message contains no unsafe characters", async () => {
            // Cheap fast-path — no allocation on the common case where the
            // developer never interpolated user input that needs escaping.
            const transport = new TestTransport({ formatter: new StubFormatter() });
            const record = createTestLogRecord({ message: "all good here" });

            await transport.handle(record);

            expect(transport.asyncWrites[0]?.record).toBe(record);
        });
    });
});
