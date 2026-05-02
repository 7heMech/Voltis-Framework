import { describe, expect, test } from "bun:test";

import { MemoryProcessor } from "@voltis/modules/Logging/Processors/MemoryProcessor";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("MemoryProcessor", () => {
    test("attaches an extra.memory snapshot with rss and heapUsed in bytes", () => {
        // The processor reads from process.memoryUsage(); we can only assert
        // shape and reasonable bounds.
        const processor = new MemoryProcessor();
        const record = createTestLogRecord();

        const processed = processor.process(record);

        expect(processed.extra.memory).toBeDefined();
        const memorySnapshot = processed.extra.memory as { rss: number; heapUsed: number };
        expect(typeof memorySnapshot.rss).toBe("number");
        expect(typeof memorySnapshot.heapUsed).toBe("number");
        expect(memorySnapshot.rss).toBeGreaterThan(0);
        expect(memorySnapshot.heapUsed).toBeGreaterThan(0);
        // Sanity guard: rss is the resident set size and is always >= heapUsed.
        expect(memorySnapshot.rss).toBeGreaterThanOrEqual(memorySnapshot.heapUsed);
    });

    test("returns the same record reference (in-place mutation)", () => {
        const processor = new MemoryProcessor();
        const record = createTestLogRecord();

        expect(processor.process(record)).toBe(record);
    });

    test("does not overwrite unrelated fields in extra", () => {
        // Multiple processors share `extra` in registration order; nothing
        // already attached should be lost.
        const processor = new MemoryProcessor();
        const record = createTestLogRecord({ extra: { existing: "value" } });

        processor.process(record);

        expect(record.extra.existing).toBe("value");
        expect(record.extra.memory).toBeDefined();
    });
});
