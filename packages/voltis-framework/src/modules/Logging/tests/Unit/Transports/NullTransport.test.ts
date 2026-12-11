import { describe, expect, test } from "bun:test";

import { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { NullTransport } from "#voltis/modules/Logging/Transports/NullTransport";
import { createWrittenTestLogRecord } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("NullTransport", () => {
    test("minimumLevel is SILENT so it acts as the explicit no-output sink", () => {
        // Setting minimumLevel to SILENT was historically a footgun (records
        // with `level >= 0` would all pass) but Logger now gates against this
        // so a null transport that is the only output behaves correctly.
        const transport = new NullTransport();

        expect(transport.minimumLevel).toBe(LogLevel.SILENT);
    });

    test("bubble defaults to true — irrelevant when null is the only transport, but consistent with siblings", () => {
        const transport = new NullTransport();
        expect(transport.bubble).toBe(true);
    });

    test("handle returns without throwing for any record", async () => {
        const transport = new NullTransport();
        const record = createWrittenTestLogRecord({ message: "discarded" });

        await expect(transport.handle(record)).resolves.toBeUndefined();
    });

    test("writeImmediately answers NotWritten: it keeps no record, so it must never count as having written one", () => {
        // An answer of Written here would let a fatal failure's record
        // count as written in an app whose only transport discards it, and
        // the stderr line that reports it would never be written.
        const transport = new NullTransport();
        const record = createWrittenTestLogRecord({ message: "discarded" });

        expect(transport.writeImmediately(record)).toBe(ImmediateWriteOutcome.NotWritten);
    });

    test("flush and close are no-op resolved promises", async () => {
        const transport = new NullTransport();

        await expect(transport.flush()).resolves.toBeUndefined();
        await expect(transport.close()).resolves.toBeUndefined();
    });
});
