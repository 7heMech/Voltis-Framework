import { Instant } from "voltis/datetime";

import { describe, expect, test } from "bun:test";

import { TimestampProcessor } from "@voltis/modules/Logging/Processors/TimestampProcessor";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("TimestampProcessor", () => {
    test("attaches a numeric high-resolution timestamp under extra.tsHiRes", () => {
        // performance.now() values are floating-point milliseconds with sub-ms
        // resolution. The test asserts shape rather than a specific value
        // because the number is non-deterministic by design.
        const processor = new TimestampProcessor();
        const record = createTestLogRecord();

        const processed = processor.process(record);

        expect(typeof processed.extra.tsHiRes).toBe("number");
        expect(processed.extra.tsHiRes).toBeGreaterThan(0);
    });

    test("returns the same record reference — processors mutate in place rather than allocate a new record", () => {
        // The processor pipeline mutates `record.extra` directly; allocating
        // a new record per processor would be wasteful on the hot path.
        const processor = new TimestampProcessor();
        const record = createTestLogRecord();

        const processed = processor.process(record);

        expect(processed).toBe(record);
    });

    test("does not overwrite the primary record.timestamp", () => {
        // The Date timestamp is set at record creation by the Logger and is
        // canonical. tsHiRes is purely supplementary.
        const processor = new TimestampProcessor();
        const originalTimestamp = Instant.fromIso("2026-05-01T08:36:04.182Z");
        const record = createTestLogRecord({ timestamp: originalTimestamp });

        processor.process(record);

        expect(record.timestamp).toBe(originalTimestamp);
    });
});
