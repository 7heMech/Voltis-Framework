import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { RequestIdProcessor } from "@voltis/modules/Logging/Processors/RequestIdProcessor";
import {
    getGlobalLogger,
    getGlobalRequestIdProcessor,
    resetGlobalLogger,
    setGlobalLogger,
    setGlobalRequestIdProcessor,
} from "@voltis/modules/Logging/GlobalLoggerAccessor";

function buildIsolatedLogger(): Logger
{
    return new Logger({
        minimumLevel: LogLevel.INFO,
        defaultChannel: "Test",
        transports: [new NullTransport()],
        processors: [],
        queueMaxSize: 100,
    });
}

describe("GlobalLoggerAccessor", () => {
    // Reset the cross-bundle global slot before AND after every test. The
    // slot lives on `globalThis` and is shared across every test file in the
    // process, so other suites that publish a Logger via
    // `ensureTestLoggerBootstrapped` would leak into our "unbound state"
    // tests if we did not reset before. After-resets keep us tidy for
    // anyone that runs after.
    beforeEach(() => {
        resetGlobalLogger();
    });
    afterEach(() => {
        resetGlobalLogger();
    });

    describe("logger slot", () => {
        test("getGlobalLogger throws a clear error when no logger has been bound yet", () => {
            // The error message is part of the bootstrap-debugging UX — it
            // tells developers to instantiate Application before calling log().
            expect(() => getGlobalLogger()).toThrow(/log\(\) was called before the Logging module finished its default bootstrap/u);
        });

        test("setGlobalLogger publishes the instance and getGlobalLogger returns the same reference", () => {
            const logger = buildIsolatedLogger();

            setGlobalLogger(logger);

            expect(getGlobalLogger()).toBe(logger);
        });

        test("resetGlobalLogger clears the slot — subsequent get throws again", () => {
            setGlobalLogger(buildIsolatedLogger());

            resetGlobalLogger();

            expect(() => getGlobalLogger()).toThrow();
        });

        test("rebinding via setGlobalLogger replaces the previously published instance", () => {
            const first = buildIsolatedLogger();
            const second = buildIsolatedLogger();

            setGlobalLogger(first);
            setGlobalLogger(second);

            expect(getGlobalLogger()).toBe(second);
            expect(getGlobalLogger()).not.toBe(first);
        });
    });

    describe("request id processor slot", () => {
        test("returns null until a processor has been published", () => {
            // Userland code that uses `getGlobalRequestIdProcessor()` from a
            // queue worker before HTTP is wired must see null and handle it
            // gracefully (the docs show the optional-chain pattern).
            expect(getGlobalRequestIdProcessor()).toBeNull();
        });

        test("set/get round-trips the published processor instance", () => {
            const processor = new RequestIdProcessor();

            setGlobalRequestIdProcessor(processor);

            expect(getGlobalRequestIdProcessor()).toBe(processor);
        });

        test("resetGlobalLogger also clears the request id processor slot", () => {
            // Both the logger and the request-id processor live in the same
            // global slot; resetting must drop both so a test reset is total.
            setGlobalRequestIdProcessor(new RequestIdProcessor());

            resetGlobalLogger();

            expect(getGlobalRequestIdProcessor()).toBeNull();
        });
    });
});
