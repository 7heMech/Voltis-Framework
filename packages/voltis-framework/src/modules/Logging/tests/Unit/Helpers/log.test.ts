import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { NullTransport } from "#voltis/modules/Logging/Transports/NullTransport";
import { resetGlobalLogger, setGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "#voltis/modules/Logging/Helpers/log";

describe("log() helper", () => {
    // Reset the global slot before AND after — the slot survives across test
    // files, so other suites can leak a Logger into our "unbound state" test.
    beforeEach(() => {
        resetGlobalLogger();
    });
    afterEach(() => {
        resetGlobalLogger();
    });

    test("returns the published global Logger instance", () => {
        // log() is a one-line wrapper around getGlobalLogger() — userland
        // calls log() everywhere, so the round-trip must be exact.
        const logger = new Logger({
            minimumLevel: LogLevel.INFO,
            defaultChannel: "Test",
            transports: [new NullTransport()],
            processors: [],
            queueMaxSize: 100,
        });

        setGlobalLogger(logger);

        expect(log()).toBe(logger);
    });

    test("throws the bootstrap-order error when called before any Logger has been published", () => {
        expect(() => log()).toThrow(/before the Logging module finished its default bootstrap/u);
    });
});
