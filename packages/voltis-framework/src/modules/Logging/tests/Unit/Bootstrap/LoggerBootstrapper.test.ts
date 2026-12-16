import { afterEach, describe, expect, test } from "bun:test";

import { LoggerBootstrapper } from "#voltis/modules/Logging/Bootstrap/LoggerBootstrapper";
import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import {
    getGlobalLogger,
    resetGlobalLogger,
} from "#voltis/modules/Logging/GlobalLoggerAccessor";

describe("LoggerBootstrapper", () => {
    afterEach(() => {
        resetGlobalLogger();
    });

    describe("bootDefault", () => {
        test("returns a Logger instance and publishes it to the global slot", () => {
            // Phase 1 of the two-phase bootstrap. The instance must be both
            // returned (so Application can keep a reference) and published to
            // the global slot (so log() works immediately).
            const bootstrapper = new LoggerBootstrapper();

            const bootstrappedLogger = bootstrapper.bootDefault();

            expect(bootstrappedLogger).toBeInstanceOf(Logger);
            expect(getGlobalLogger()).toBe(bootstrappedLogger);
        });

        test("the Phase 1 default logger emits records at INFO and above", async () => {
            // The default level is INFO so DEBUG never reaches transports
            // before the userland config has loaded. We assert behaviour rather
            // than reach in to read the private level field.
            const bootstrapper = new LoggerBootstrapper();
            const bootstrappedLogger = bootstrapper.bootDefault();

            const consoleStdoutWrites: string[] = [];
            const consoleStderrWrites: string[] = [];
            const originalLog = console.log;
            const originalError = console.error;

            console.log = function(line: string) { consoleStdoutWrites.push(line); };
            console.error = function(line: string) { consoleStderrWrites.push(line); };

            try
            {
                bootstrappedLogger.debug("dropped-by-default-info-level");
                bootstrappedLogger.info("kept");
                bootstrappedLogger.warn("kept-warn");

                await bootstrappedLogger.flush();

                // Debug below INFO must not surface anywhere.
                expect(consoleStdoutWrites.some((line) => line.includes("dropped-by-default-info-level"))).toBe(false);
                // INFO + WARN should both surface (INFO on stdout, WARN on stderr).
                expect(consoleStdoutWrites.some((line) => line.includes("kept"))).toBe(true);
                expect(consoleStderrWrites.some((line) => line.includes("kept-warn"))).toBe(true);
            }
            finally
            {
                console.log = originalLog;
                console.error = originalError;
            }
        });

        test("calling bootDefault twice publishes a fresh instance and replaces the previous one", () => {
            // Phase 2 (LoggerConfigurator.apply) is supposed to mutate the
            // existing instance in place — but bootDefault() itself is allowed
            // to replace, since it is only called from Application's
            // constructor where there cannot be a meaningful prior reference.
            const first = new LoggerBootstrapper().bootDefault();
            const second = new LoggerBootstrapper().bootDefault();

            expect(getGlobalLogger()).toBe(second);
            expect(first).not.toBe(second);
        });

        test("the published Logger uses the framework default channel name 'Voltis'", async () => {
            // Records emitted before userland config loads carry the framework
            // default channel — easy to identify in the terminal output.
            const bootstrapper = new LoggerBootstrapper();
            const bootstrappedLogger = bootstrapper.bootDefault();

            const consoleStdoutWrites: string[] = [];
            const originalLog = console.log;
            console.log = function(line: string) { consoleStdoutWrites.push(line); };

            try
            {
                bootstrappedLogger.info("phase-1-message");

                await bootstrappedLogger.flush();

                expect(consoleStdoutWrites.some((line) => line.includes("[Voltis]") && line.includes("phase-1-message"))).toBe(true);
            }
            finally
            {
                console.log = originalLog;
            }

            // Defensive use of the constant to prevent unused-import warnings
            expect(LogLevel.INFO).toBeGreaterThan(LogLevel.DEBUG);
        });
    });
});
