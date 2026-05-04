import { describe, expect, test } from "bun:test";

import { IntrospectionProcessor } from "@voltis/modules/Logging/Processors/IntrospectionProcessor";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("IntrospectionProcessor", () => {
    test("attaches an extra.source object with file, line, and function fields", () => {
        const processor = new IntrospectionProcessor();
        const record = createTestLogRecord();

        const processed = processor.process(record);

        expect(processed.extra.source).toBeDefined();
        const source = processed.extra.source as { file: string; line: number; function: string };
        expect(typeof source.file).toBe("string");
        expect(source.file.length).toBeGreaterThan(0);
        expect(typeof source.line).toBe("number");
        expect(source.line).toBeGreaterThan(0);
        expect(typeof source.function).toBe("string");
    });

    test("skips frames originating from inside the Logging module itself", () => {
        // The reported call site must be the user-meaningful one — not the
        // Logger's internal dispatch frame. We invoke the processor directly
        // (so the call site here IS the test file) and verify it does not
        // report a Logging module path.
        const processor = new IntrospectionProcessor();
        const record = createTestLogRecord();

        processor.process(record);

        const source = record.extra.source as { file: string };
        expect(source.file).not.toMatch(/\/Logging\/Logger\.[jt]s/u);
        expect(source.file).not.toMatch(/\/Logging\/ChannelLogger\.[jt]s/u);
        expect(source.file).not.toMatch(/\/Logging\/LogQueue\.[jt]s/u);
    });

    test("returns the same record reference (in-place mutation)", () => {
        const processor = new IntrospectionProcessor();
        const record = createTestLogRecord();

        expect(processor.process(record)).toBe(record);
    });
});
