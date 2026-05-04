import { afterEach, describe, expect, test } from "bun:test";

import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { EnvProcessor } from "@voltis/modules/Logging/Processors/EnvProcessor";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("EnvProcessor", () => {
    afterEach(() => {
        clearGlobalConfigState();
    });

    test("attaches extra.env from the active ConfigRepository's app.environment value", () => {
        // Reads at log time so changes from `config.set('app.environment', ...)`
        // (rare, but supported) propagate immediately to subsequent records.
        const repository = new ConfigRepository();
        repository.set("app.environment", "production");
        installTestConfigRepository(repository);

        const processor = new EnvProcessor();
        const record = createTestLogRecord();

        const processed = processor.process(record);

        expect(processed.extra.env).toBe("production");
    });

    test("does not attach extra.env when app.environment is not configured (env is undefined)", () => {
        // The processor reads via config(); when the key is missing we leave
        // extra.env unset rather than attaching a sentinel.
        installTestConfigRepository(new ConfigRepository());

        const processor = new EnvProcessor();
        const record = createTestLogRecord();

        processor.process(record);

        expect(record.extra.env).toBeUndefined();
    });

    test("emits a stderr diagnostic but never throws when the global config repository is not bound yet", () => {
        // Phase-1 startup logs may produce records before ConfigBootstrapper
        // has run. The processor must skip gracefully — calling log() here
        // would risk recursive dispatch through the same processor.
        const stderrCaptures: unknown[] = [];
        const originalErrorWriter = console.error;
        console.error = function(...args: unknown[]) { stderrCaptures.push(args); };

        try
        {
            // No installTestConfigRepository call — config() will throw.
            const processor = new EnvProcessor();
            const record = createTestLogRecord();

            expect(() => processor.process(record)).not.toThrow();

            expect(stderrCaptures).toHaveLength(1);
            expect(String(stderrCaptures[0])).toContain("EnvProcessor skipped attaching extra.env");
            expect(record.extra.env).toBeUndefined();
        }
        finally
        {
            console.error = originalErrorWriter;
        }
    });

    test("returns the same record reference (in-place mutation)", () => {
        installTestConfigRepository(new ConfigRepository());
        const processor = new EnvProcessor();
        const record = createTestLogRecord();

        expect(processor.process(record)).toBe(record);
    });
});
