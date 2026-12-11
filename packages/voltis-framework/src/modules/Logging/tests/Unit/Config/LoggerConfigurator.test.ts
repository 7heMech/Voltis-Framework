import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { LoggerConfigurator } from "#voltis/modules/Logging/Config/LoggerConfigurator";
import { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { LoggerError } from "#voltis/modules/Logging/Errors/LoggerError";
import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { LogSecretMasker } from "#voltis/modules/Logging/Masking/LogSecretMasker";
import { ConsoleTransport } from "#voltis/modules/Logging/Transports/ConsoleTransport";
import { FileTransport } from "#voltis/modules/Logging/Transports/FileTransport";
import { NullTransport } from "#voltis/modules/Logging/Transports/NullTransport";
import { RotatingFileTransport } from "#voltis/modules/Logging/Transports/RotatingFileTransport";
import { EnvProcessor } from "#voltis/modules/Logging/Processors/EnvProcessor";
import { MemoryProcessor } from "#voltis/modules/Logging/Processors/MemoryProcessor";
import { TimestampProcessor } from "#voltis/modules/Logging/Processors/TimestampProcessor";
import { IntrospectionProcessor } from "#voltis/modules/Logging/Processors/IntrospectionProcessor";
import { RequestIdProcessor } from "#voltis/modules/Logging/Processors/RequestIdProcessor";
import { UserIdProcessor } from "#voltis/modules/Logging/Processors/UserIdProcessor";
import {
    resetGlobalLogger,
} from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";
import type { IanaTimeZone } from "voltis/datetime";

function buildLogger(): Logger
{
    return new Logger({
        minimumLevel: LogLevel.INFO,
        defaultChannel: "Voltis",
        transports: [],
        processors: [],
        queueMaxSize: 100,
    });
}

function makeMinimalConfig(overrides: Partial<LoggingConfigShape> = {}): LoggingConfigShape
{
    return {
        level: "info",
        default: "app",
        channels: [{ name: "app" }],
        transports: [{ driver: "null" }],
        ...overrides,
    } as LoggingConfigShape;
}

describe("LoggerConfigurator", () => {
    afterEach(() => {
        resetGlobalLogger();
    });

    describe("apply — level + framework level", () => {
        test("translates the lowercase level string to the numeric LogLevel and sets it on the Logger", async () => {
            // We assert behaviour, not internals: an info record must be dropped
            // and a warn record must reach the transport when level is 'warn'.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({ level: "warn" }));

            const captured: string[] = [];
            logger.setTransports([{
                minimumLevel: LogLevel.DEBUG,
                bubble: true,
                handle: function(record) { captured.push(record.message); return Promise.resolve(); },
                writeImmediately: function(record) { captured.push(record.message); return ImmediateWriteOutcome.Written; },
                flush: function() { return Promise.resolve(); },
                close: function() { return Promise.resolve(); },
            }]);
            logger.setProcessors([]);

            logger.info("dropped-by-warn");
            logger.warn("kept-by-warn");

            await logger.flush();

            expect(captured).toEqual(["kept-by-warn"]);
        });

        test("framework.level on the config is applied as an additional gate for framework channels only", async () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                level: "debug",
                framework: { level: "error" },
            }));

            // Replace the null transport with a capturing-style transport.
            const captured: Array<{ channel: string; level: number }> = [];
            logger.setTransports([{
                minimumLevel: LogLevel.DEBUG,
                bubble: true,
                handle: function(record) { captured.push({ channel: record.channel, level: record.level }); return Promise.resolve(); },
                writeImmediately: function(record) { captured.push({ channel: record.channel, level: record.level }); return ImmediateWriteOutcome.Written; },
                flush: function() { return Promise.resolve(); },
                close: function() { return Promise.resolve(); },
            }]);
            // Strip env processor since config repo isn't installed.
            logger.setProcessors([]);

            logger.channel("HTTP").info("framework-info-suppressed-by-error-floor");
            logger.channel("HTTP").error("framework-error-kept");
            logger.channel("app").debug("userland-debug-kept-by-debug-floor");

            await logger.flush();

            const channels = captured.map((entry) => entry.channel);
            expect(channels).toEqual(["HTTP", "app"]);
        });
    });

    describe("apply — channel validation", () => {
        test("throws a LoggerError when userland declares a reserved framework channel by name", () => {
            // Reserved names must remain framework-owned. The error message
            // points users to logging.framework.level instead.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                channels: [{ name: "HTTP" }],
            }))).toThrow(LoggerError);

            expect(() => configurator.apply(logger, makeMinimalConfig({
                channels: [{ name: "HTTP" }],
            }))).toThrow(/'HTTP' is a reserved framework channel/u);
        });

        test("throws a LoggerError when logging.default is a reserved framework channel name", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                default: "Router",
            }))).toThrow(LoggerError);

            expect(() => configurator.apply(logger, makeMinimalConfig({
                default: "Router",
            }))).toThrow(/'Router' is a reserved framework channel/u);
        });
    });

    describe("apply — the queue's and the event system's channels are reserved", () =>
    {
        // The Queue module logs its workers, its schedule and every job's
        // failure on `Queue`, and the Events module its dispatches on
        // `Events`. An app that declared either would take control of
        // those records from logging.framework.level.
        test.each(["Queue", "Events"])("an app declaring a '%s' channel in logging.channels fails at boot", (channelName) =>
        {
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });
            const refusal = FailureCapture.thrown(
                () => configurator.apply(buildLogger(), makeMinimalConfig({ channels: [{ name: "app" }, { name: channelName }] })),
                LoggerError
            );

            expect(refusal.message).toBe(
                `'${channelName}' is a reserved framework channel and cannot be declared in logging.channels. ` +
                "Use logging.framework.level to control framework channel verbosity."
            );
        });

        test.each(["Queue", "Events"])("an app naming '%s' as logging.default fails at boot", (channelName) =>
        {
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });
            const refusal = FailureCapture.thrown(
                () => configurator.apply(buildLogger(), makeMinimalConfig({ default: channelName })),
                LoggerError
            );

            expect(refusal.message).toStartWith(
                `'${channelName}' is a reserved framework channel and cannot be used as logging.default.`
            );
        });
    });

    describe("apply — per-channel level overrides", () => {
        test("applies channel level overrides so a channel can be more verbose than the global minimum", async () => {
            // Global level: warn. Billing channel level: debug.
            // A DEBUG record on Billing must be dispatched; a DEBUG record on any
            // other channel must be suppressed.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                level: "warn",
                channels: [{ name: "Billing", level: "debug" }],
            }));

            // Replace transport with capturing stub and strip EnvProcessor
            // (config repo is not bootstrapped in unit tests).
            const captured: Array<{ channel: string; level: number }> = [];
            logger.setTransports([{
                minimumLevel: LogLevel.DEBUG,
                bubble: true,
                handle: function(record) { captured.push({ channel: record.channel, level: record.level }); return Promise.resolve(); },
                writeImmediately: function(record) { captured.push({ channel: record.channel, level: record.level }); return ImmediateWriteOutcome.Written; },
                flush: function() { return Promise.resolve(); },
                close: function() { return Promise.resolve(); },
            }]);
            logger.setProcessors([]);

            logger.channel("Billing").debug("billing-debug-kept");
            logger.channel("Orders").debug("orders-debug-suppressed");
            logger.channel("Billing").warn("billing-warn-kept");

            await logger.flush();

            expect(captured.map((r) => r.channel + ":" + r.level)).toEqual([
                `Billing:${LogLevel.DEBUG}`,
                `Billing:${LogLevel.WARN}`,
            ]);
        });

        test("clears previous channel overrides when apply() is called again without them", async () => {
            // Simulates a hot-reload that removes a channel override.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            const captured: string[] = [];
            const capturingTransport = {
                minimumLevel: LogLevel.DEBUG,
                bubble: true,
                handle: function(record: { message: string }) { captured.push(record.message); return Promise.resolve(); },
                writeImmediately: function(record: { message: string }) { captured.push(record.message); return ImmediateWriteOutcome.Written; },
                flush: function() { return Promise.resolve(); },
                close: function() { return Promise.resolve(); },
            };

            // First apply — Billing has a debug override.
            configurator.apply(logger, makeMinimalConfig({
                level: "warn",
                channels: [{ name: "Billing", level: "debug" }],
            }));
            logger.setTransports([capturingTransport]);
            logger.setProcessors([]);

            logger.channel("Billing").debug("first-apply-kept");
            await logger.flush();

            // Second apply — Billing no longer has an override; falls back to warn.
            configurator.apply(logger, makeMinimalConfig({
                level: "warn",
                channels: [{ name: "Billing" }],
            }));
            logger.setTransports([capturingTransport]);
            logger.setProcessors([]);

            logger.channel("Billing").debug("second-apply-suppressed");
            logger.channel("Billing").warn("second-apply-kept");
            await logger.flush();

            expect(captured).toEqual(["first-apply-kept", "second-apply-kept"]);
        });
    });

    describe("apply — default channel", () => {
        test("sets the root logger default channel from logging.default", async () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({ default: "billing" }));

            const captured: string[] = [];
            logger.setTransports([{
                minimumLevel: LogLevel.DEBUG,
                bubble: true,
                handle: function(record) {
                    captured.push(record.channel);
                    return Promise.resolve();
                },
                writeImmediately: function(record) {
                    captured.push(record.channel);

                    return ImmediateWriteOutcome.Written;
                },
                flush: function() {
                    return Promise.resolve();
                },
                close: function() {
                    return Promise.resolve();
                },
            }]);
            logger.setProcessors([]);

            logger.info("hello");
            await logger.flush();

            expect(captured).toEqual(["billing"]);
        });
    });

    describe("apply — transport construction", () => {
        // Tests that construct file or rotating-file transports need a real
        // writable directory on disk — the permission pre-flight added to
        // LoggerConfigurator.apply() eagerly tries mkdirSync + accessSync so
        // it can fail fast at boot rather than inside the async queue drain.
        let writableBasePath: string;

        beforeAll(() => {
            writableBasePath = mkdtempSync(joinPath(tmpdir(), "voltis-configurator-test-"));
        });

        afterAll(() => {
            rmSync(writableBasePath, { recursive: true, force: true });
        });

        test("constructs a ConsoleTransport for { driver: 'console' }", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "console", format: "pretty" }],
            }));

            const constructedTransports = (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
            expect(constructedTransports).toHaveLength(1);
            expect(constructedTransports[0]).toBeInstanceOf(ConsoleTransport);
        });

        test("constructs a FileTransport for { driver: 'file' } and resolves the path against applicationBasePath", () => {
            // Userland writes a relative path in config; the configurator
            // makes it absolute against the app base path so logs land under
            // the userland app, not the framework package.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: writableBasePath });

            configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "storage/logs/app.log" }],
            }));

            const transports = (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
            expect(transports[0]).toBeInstanceOf(FileTransport);
            expect((transports[0] as FileTransport).path).toBe(joinPath(writableBasePath, "storage/logs/app.log"));
        });

        test("preserves an absolute path verbatim instead of joining it under applicationBasePath", () => {
            // Even when applicationBasePath is set, an absolute transport path
            // must not be prefixed — the user gave us the exact location they want.
            const absoluteLogPath = joinPath(writableBasePath, "absolute", "voltis.log");
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: joinPath(writableBasePath, "other") });

            configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: absoluteLogPath }],
            }));

            const transports = (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
            expect((transports[0] as FileTransport).path).toBe(absoluteLogPath);
        });

        test("constructs a RotatingFileTransport with the daily strategy by default", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: writableBasePath });

            configurator.apply(logger, makeMinimalConfig({
                transports: [{
                    driver: "rotating-file",
                    path: "storage/logs/app.log",
                    rotation: {},
                }],
            }));

            const transports = (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
            expect(transports[0]).toBeInstanceOf(RotatingFileTransport);
        });

        test("rotating-file with strategy: 'size' requires maxBytes — throws LoggerError otherwise", () => {
            // Failing fast at boot is the right move; a size-based rotation
            // without maxBytes would never rotate, defeating the point.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: writableBasePath });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{
                    driver: "rotating-file",
                    path: "storage/logs/app.log",
                    rotation: { strategy: "size" },
                }],
            }))).toThrow(LoggerError);

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{
                    driver: "rotating-file",
                    path: "storage/logs/app.log",
                    rotation: { strategy: "size" },
                }],
            }))).toThrow(/maxBytes/u);
        });

        test("constructs a NullTransport for { driver: 'null' }", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "null" }],
            }));

            const transports = (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
            expect(transports[0]).toBeInstanceOf(NullTransport);
        });

        test("throws a LoggerError listing valid drivers when an unknown driver is supplied", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "syslog" } as never],
            }))).toThrow(LoggerError);

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "syslog" } as never],
            }))).toThrow(/Valid drivers are: console, file, rotating-file, null/u);
        });
    });

    describe("apply — console transport minimum-level floor", () => {
        // The floor is how console-command boots keep the boot narrative
        // out of the terminal: Application.bootForCommand() derives it
        // from argv and threads it through apply(). It applies to console
        // transports only and only ever raises the effective minimum.
        function builtTransports(logger: Logger): ReadonlyArray<unknown>
        {
            return (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
        }

        test("floors an unlevelled console transport at the supplied level", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(
                logger,
                makeMinimalConfig({ transports: [{ driver: "console", format: "pretty" }] }),
                { consoleTransportMinimumLevelFloor: LogLevel.WARN }
            );

            expect((builtTransports(logger)[0] as ConsoleTransport).minimumLevel).toBe(LogLevel.WARN);
        });

        test("a stricter config-declared console level wins over a lower floor — the floor only ever raises", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(
                logger,
                makeMinimalConfig({ transports: [{ driver: "console", level: "error" } as never] }),
                { consoleTransportMinimumLevelFloor: LogLevel.WARN }
            );

            expect((builtTransports(logger)[0] as ConsoleTransport).minimumLevel).toBe(LogLevel.ERROR);
        });

        test("a looser config-declared console level is raised to the floor", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(
                logger,
                makeMinimalConfig({ transports: [{ driver: "console", level: "debug" } as never] }),
                { consoleTransportMinimumLevelFloor: LogLevel.WARN }
            );

            expect((builtTransports(logger)[0] as ConsoleTransport).minimumLevel).toBe(LogLevel.WARN);
        });

        test("a null floor (and absent options) leaves the console transport at its configured or default minimum", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(
                logger,
                makeMinimalConfig({ transports: [{ driver: "console" }] }),
                { consoleTransportMinimumLevelFloor: null }
            );

            // AbstractTransport defaults to DEBUG when no level is configured.
            expect((builtTransports(logger)[0] as ConsoleTransport).minimumLevel).toBe(LogLevel.DEBUG);

            const unoptioned = buildLogger();
            configurator.apply(unoptioned, makeMinimalConfig({ transports: [{ driver: "console" }] }));

            expect((builtTransports(unoptioned)[0] as ConsoleTransport).minimumLevel).toBe(LogLevel.DEBUG);
        });

        test("file transports are untouched by the floor — the full boot narrative always lands in the log files", () => {
            const writableBasePath = mkdtempSync(joinPath(tmpdir(), "voltis-configurator-floor-"));

            try
            {
                const logger = buildLogger();
                const configurator = new LoggerConfigurator({ applicationBasePath: writableBasePath });

                configurator.apply(
                    logger,
                    makeMinimalConfig({
                        transports: [
                            { driver: "console" },
                            { driver: "file", path: "storage/logs/app.log" } as never,
                        ],
                    }),
                    { consoleTransportMinimumLevelFloor: LogLevel.ERROR }
                );

                const transports = builtTransports(logger);
                expect((transports[0] as ConsoleTransport).minimumLevel).toBe(LogLevel.ERROR);
                expect((transports[1] as FileTransport).minimumLevel).toBe(LogLevel.DEBUG);
            }
            finally
            {
                rmSync(writableBasePath, { recursive: true, force: true });
            }
        });

        test("every console transport in a multi-transport config is floored", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(
                logger,
                makeMinimalConfig({
                    transports: [
                        { driver: "console", format: "pretty" },
                        { driver: "console", format: "json" },
                    ],
                }),
                { consoleTransportMinimumLevelFloor: LogLevel.WARN }
            );

            const transports = builtTransports(logger);
            expect((transports[0] as ConsoleTransport).minimumLevel).toBe(LogLevel.WARN);
            expect((transports[1] as ConsoleTransport).minimumLevel).toBe(LogLevel.WARN);
        });
    });

    describe("apply — console transport suppression", () => {
        // Suppression exists for detached serve children: their stdout is a
        // capture file nobody tails, so every console-driver slot becomes a
        // NullTransport (a discard sink) while the file-backed transports in
        // the same config keep receiving the full record stream.
        function builtTransports(logger: Logger): ReadonlyArray<unknown>
        {
            return (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
        }

        test("consoleTransportSuppressed: true replaces the console-driver slot with a NullTransport", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/app",
                verifyDirectoryAccessibility: false,
            });

            // The file transport is the surviving sink the detached-mode
            // guard demands — a console-only config is its own (throwing)
            // case below.
            configurator.apply(
                logger,
                makeMinimalConfig({
                    transports: [
                        { driver: "console", format: "pretty" },
                        { driver: "file", path: "storage/logs/app.log" },
                    ],
                }),
                { consoleTransportSuppressed: true }
            );

            const transports = builtTransports(logger);
            expect(transports).toHaveLength(2);
            // The declared driver is 'console', so a NullTransport here can
            // only have come from the suppression branch — never from the
            // separate 'null' driver branch.
            expect(transports[0]).toBeInstanceOf(NullTransport);
        });

        test("file and rotating-file transports in the same config are untouched by suppression and keep their resolved absolute paths", () => {
            // verifyDirectoryAccessibility is switched off so the synthetic
            // base path never has to exist on disk — the seam documented on
            // LoggerConfiguratorOptions for exactly this kind of test.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/detached-app",
                verifyDirectoryAccessibility: false,
            });

            configurator.apply(
                logger,
                makeMinimalConfig({
                    transports: [
                        { driver: "console" },
                        { driver: "file", path: "storage/logs/app.log" },
                        { driver: "rotating-file", path: "storage/logs/http.log", rotation: {} },
                    ],
                }),
                { consoleTransportSuppressed: true }
            );

            const transports = builtTransports(logger);
            expect(transports).toHaveLength(3);
            expect(transports[0]).toBeInstanceOf(NullTransport);
            expect(transports[1]).toBeInstanceOf(FileTransport);
            expect((transports[1] as FileTransport).path).toBe(joinPath("/detached-app", "storage/logs/app.log"));
            expect(transports[2]).toBeInstanceOf(RotatingFileTransport);
            expect((transports[2] as RotatingFileTransport).path).toBe(joinPath("/detached-app", "storage/logs/http.log"));
        });

        test("consoleTransportSuppressed: false and an omitted key both leave the console transport as a ConsoleTransport", () => {
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            const explicitlyOff = buildLogger();
            configurator.apply(
                explicitlyOff,
                makeMinimalConfig({ transports: [{ driver: "console" }] }),
                { consoleTransportSuppressed: false }
            );
            expect(builtTransports(explicitlyOff)[0]).toBeInstanceOf(ConsoleTransport);

            // An options object that simply never mentions the key must
            // default to unsuppressed — the `?? false` branch.
            const keyOmitted = buildLogger();
            configurator.apply(
                keyOmitted,
                makeMinimalConfig({ transports: [{ driver: "console" }] }),
                { consoleTransportMinimumLevelFloor: null }
            );
            expect(builtTransports(keyOmitted)[0]).toBeInstanceOf(ConsoleTransport);
        });

        test("suppression wins over a consoleTransportMinimumLevelFloor and a config-declared console level — the slot is a NullTransport, not a floored ConsoleTransport", () => {
            // A floor merely raises the console minimum; suppression removes
            // the console entirely. When both arrive together (and the config
            // even declares its own level), suppression must take precedence.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/app",
                verifyDirectoryAccessibility: false,
            });

            configurator.apply(
                logger,
                makeMinimalConfig({
                    transports: [
                        { driver: "console", level: "error" },
                        { driver: "file", path: "storage/logs/app.log" },
                    ],
                }),
                { consoleTransportSuppressed: true, consoleTransportMinimumLevelFloor: LogLevel.WARN }
            );

            expect(builtTransports(logger)[0]).toBeInstanceOf(NullTransport);
        });

        test("every console transport in a multi-console config is suppressed while the file sink survives untouched", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/app",
                verifyDirectoryAccessibility: false,
            });

            configurator.apply(
                logger,
                makeMinimalConfig({
                    transports: [
                        { driver: "console", format: "pretty" },
                        { driver: "console", format: "json" },
                        { driver: "file", path: "storage/logs/app.log" },
                    ],
                }),
                { consoleTransportSuppressed: true }
            );

            const transports = builtTransports(logger);
            expect(transports).toHaveLength(3);
            expect(transports[0]).toBeInstanceOf(NullTransport);
            expect(transports[1]).toBeInstanceOf(NullTransport);
            expect(transports[2]).toBeInstanceOf(FileTransport);
        });

        test("a console-only config throws LoggerError under suppression — a detached server must never run with no log sink at all", () => {
            // Regression: suppression used to swap the only transport for a
            // NullTransport and carry on, so a 12-factor console-only
            // config produced a healthy detached server that logged to
            // nothing, anywhere, with no signal. The boot now refuses.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            let caughtError: unknown = null;

            try
            {
                configurator.apply(
                    logger,
                    makeMinimalConfig({ transports: [{ driver: "console", format: "pretty" }] }),
                    { consoleTransportSuppressed: true }
                );
            }
            catch (applyError)
            {
                caughtError = applyError;
            }

            expect(caughtError).toBeInstanceOf(LoggerError);

            const sinkError = caughtError as LoggerError;

            // Path-unique phrases: the message must explain the mechanism
            // and spell out the fix, not merely refuse.
            expect(sinkError.message).toContain("no log sink");
            expect(sinkError.message).toContain("config/logging.ts");
            expect(sinkError.message).toContain("Add a file-backed transport");
            expect(sinkError.message).toContain("driver: 'rotating-file'");
            expect(sinkError.message).toContain("the server with 'bun voltis serve'");
            // A detached queue worker meets the same guard, so the fix names it too.
            expect(sinkError.message).toContain("a queue worker with 'bun voltis queue:work'");
            expect(sinkError.message).not.toContain("detached server's");
        });

        test("a multi-console config with no file transport also throws under suppression — many consoles are still zero sinks", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() =>
                configurator.apply(
                    logger,
                    makeMinimalConfig({
                        transports: [
                            { driver: "console", format: "pretty" },
                            { driver: "console", format: "json" },
                        ],
                    }),
                    { consoleTransportSuppressed: true }
                )
            ).toThrow(LoggerError);
        });

        test("without suppression a console-only config stays legal — the sink guard is a detached-mode invariant, not a general logging rule", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(
                logger,
                makeMinimalConfig({ transports: [{ driver: "console", format: "pretty" }] }),
                { consoleTransportSuppressed: false }
            );

            expect(builtTransports(logger)[0]).toBeInstanceOf(ConsoleTransport);
        });

        test("a { driver: 'null' } transport builds a NullTransport under either flag value — the null driver's own branch runs ahead of the console check", () => {
            // The suppressed run carries a file sibling because the sink
            // guard (rightly) counts an explicit null driver as no sink —
            // this case pins only the branch precedence, not the guard.
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/app",
                verifyDirectoryAccessibility: false,
            });

            const suppressed = buildLogger();
            configurator.apply(
                suppressed,
                makeMinimalConfig({
                    transports: [
                        { driver: "null" },
                        { driver: "file", path: "storage/logs/app.log" },
                    ],
                }),
                { consoleTransportSuppressed: true }
            );
            expect(builtTransports(suppressed)[0]).toBeInstanceOf(NullTransport);

            const unsuppressed = buildLogger();
            configurator.apply(
                unsuppressed,
                makeMinimalConfig({ transports: [{ driver: "null" }] }),
                { consoleTransportSuppressed: false }
            );
            expect(builtTransports(unsuppressed)[0]).toBeInstanceOf(NullTransport);
        });

        test("an explicit null-only config also throws under suppression — a deliberate discard is still zero sinks for a detached server", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() =>
                configurator.apply(
                    logger,
                    makeMinimalConfig({ transports: [{ driver: "null" }] }),
                    { consoleTransportSuppressed: true }
                )
            ).toThrow(LoggerError);
        });
    });

    describe("apply — log path fidelity through describeFileTransportPaths", () => {
        // `server:status` and the detached-start checklist print
        // `logger.describeFileTransportPaths()` as the "your logs are here"
        // list — these tests pin that the configurator-resolved absolute
        // paths are exactly what surfaces there.
        test("relative config paths come back resolved under the application base path, in declaration order", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/detached-app",
                verifyDirectoryAccessibility: false,
            });

            configurator.apply(logger, makeMinimalConfig({
                transports: [
                    { driver: "console" },
                    { driver: "file", path: "storage/logs/app.log" },
                    { driver: "rotating-file", path: "storage/logs/http.log", rotation: {} },
                ],
            }));

            expect(logger.describeFileTransportPaths()).toEqual([
                joinPath("/detached-app", "storage/logs/app.log"),
                joinPath("/detached-app", "storage/logs/http.log"),
            ]);
        });

        test("suppressing the console does not change which file paths are reported — the replacement NullTransport never leaks into the list", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/detached-app",
                verifyDirectoryAccessibility: false,
            });

            configurator.apply(
                logger,
                makeMinimalConfig({
                    transports: [
                        { driver: "console" },
                        { driver: "file", path: "storage/logs/app.log" },
                    ],
                }),
                { consoleTransportSuppressed: true }
            );

            expect(logger.describeFileTransportPaths()).toEqual([
                joinPath("/detached-app", "storage/logs/app.log"),
            ]);
        });
    });

    describe("apply — processors", () => {
        test("default processor set is [EnvProcessor, RequestIdProcessor, UserIdProcessor] (env on, requestId on, userId on)", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({}));

            const processors = (logger as unknown as { processors: ReadonlyArray<unknown> }).processors;

            expect(processors).toHaveLength(3);
            expect(processors[0]).toBeInstanceOf(EnvProcessor);
            expect(processors[1]).toBeInstanceOf(RequestIdProcessor);
            expect(processors[2]).toBeInstanceOf(UserIdProcessor);
        });

        test("registers processors in the documented order: timestamp, env, memory, requestId, userId, introspection", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                processors: {
                    timestamp: true,
                    env: true,
                    memory: true,
                    requestId: true,
                    userId: true,
                    introspection: true,
                },
            }));

            const processors = (logger as unknown as { processors: ReadonlyArray<unknown> }).processors;

            expect(processors[0]).toBeInstanceOf(TimestampProcessor);
            expect(processors[1]).toBeInstanceOf(EnvProcessor);
            expect(processors[2]).toBeInstanceOf(MemoryProcessor);
            expect(processors[3]).toBeInstanceOf(RequestIdProcessor);
            expect(processors[4]).toBeInstanceOf(UserIdProcessor);
            expect(processors[5]).toBeInstanceOf(IntrospectionProcessor);
        });

        test("env: false disables EnvProcessor entirely", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                processors: { env: false, requestId: false, userId: false },
            }));

            const processors = (logger as unknown as { processors: ReadonlyArray<unknown> }).processors;
            expect(processors).toHaveLength(0);
        });

        test("apply wires the RequestIdProcessor into the Logger so log().runWithRequestId() tags records", async () => {
            // The processor instance must be the same one the Logger uses
            // internally — otherwise frames entered via log().runWithRequestId()
            // would not be visible to the processor that stamps records.
            const capturingTransport = new CapturingTransport();
            const logger = new Logger({
                minimumLevel: LogLevel.DEBUG,
                defaultChannel: "Test",
                transports: [capturingTransport],
                processors: [],
                queueMaxSize: 100,
            });
            const configurator = new LoggerConfigurator({
                applicationBasePath: "/app",
                verifyDirectoryAccessibility: false,
            });

            configurator.apply(logger, makeMinimalConfig({}));

            // EnvProcessor (installed by apply) calls config() which is not
            // bootstrapped in unit tests — replace the processor list with just
            // the RequestIdProcessor so the dispatch path stays clean.
            logger.setTransports([capturingTransport]);
            logger.setProcessors([configurator.requestIdProcessor]);

            await logger.runWithRequestId("test-req-id", async () => {
                logger.info("inside frame");
            });

            await logger.flush();

            const record = capturingTransport.records()[0];
            expect(record?.extra.requestId).toBe("test-req-id");
            expect(configurator.requestIdProcessor).toBeInstanceOf(RequestIdProcessor);
        });
    });

    describe("apply — log directory accessibility checks", () => {
        // These tests force `mkdirSync({ recursive: true })` to fail by creating
        // a regular file where the configurator expects a directory. The kernel
        // returns ENOTDIR for that case regardless of user (including root in
        // Docker), so the tests exercise the real fs path with no mocking and
        // no permission-bit dependence.
        let tempDirectory: string;
        let blockingFilePath: string;

        beforeEach(() => {
            tempDirectory = mkdtempSync(joinPath(tmpdir(), "voltis-logdir-test-"));
            // A real file occupying the spot where the log directory would go.
            blockingFilePath = joinPath(tempDirectory, "logs");
            writeFileSync(blockingFilePath, "blocking content", "utf8");
        });

        afterEach(() => {
            rmSync(tempDirectory, { recursive: true, force: true });
        });

        test("throws a LoggerError at apply() time when the log directory cannot be created — not deferred until first write", () => {
            // The file transport opens its handle lazily on first write. Without
            // an eager check at boot, this failure would only surface inside the
            // async queue drain — silently and too late for the developer.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: tempDirectory });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "logs/sub/app.log" }],
            }))).toThrow(LoggerError);
        });

        test("error message names the directory and includes the underlying errno code so the developer knows what to fix", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: tempDirectory });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "logs/sub/app.log" }],
            }))).toThrow(/logs[\\/]sub.*ENOTDIR/u);
        });

        test("the same accessibility check is enforced for rotating-file transports", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: tempDirectory });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{
                    driver: "rotating-file",
                    path: "logs/sub/app.log",
                    rotation: {},
                }],
            }))).toThrow(LoggerError);
        });

        test("apply() succeeds and creates the directory when the path is genuinely writable — happy path", () => {
            // Regression guard: the accessibility check must not reject valid
            // configurations. This runs the full mkdir + accessSync flow under
            // a clean temp directory and asserts no LoggerError is thrown.
            const writableBasePath = mkdtempSync(joinPath(tmpdir(), "voltis-logdir-ok-"));

            try
            {
                const logger = buildLogger();
                const configurator = new LoggerConfigurator({ applicationBasePath: writableBasePath });

                expect(() => configurator.apply(logger, makeMinimalConfig({
                    transports: [{ driver: "file", path: "storage/logs/app.log" }],
                }))).not.toThrow();
            }
            finally
            {
                rmSync(writableBasePath, { recursive: true, force: true });
            }
        });

        test("verifyDirectoryAccessibility: false bypasses the check entirely so framework-internal tests can wire up file transports against synthetic paths", () => {
            // Escape hatch for framework-internal integration tests that need
            // a configured Logger but do not want the boot-time fs check to
            // touch disk. The same blocking-file path that would normally
            // produce a LoggerError must produce no throw with the flag off.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({
                applicationBasePath: tempDirectory,
                verifyDirectoryAccessibility: false,
            });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "logs/sub/app.log" }],
            }))).not.toThrow();
        });

        test("verifyDirectoryAccessibility defaults to true so production callers retain the boot-time guard automatically", () => {
            // Belt-and-braces: omitting the option must produce identical
            // behaviour to passing { verifyDirectoryAccessibility: true }.
            // Both should throw against the blocking file.
            const logger = buildLogger();
            const omittedConfigurator = new LoggerConfigurator({ applicationBasePath: tempDirectory });
            const explicitConfigurator = new LoggerConfigurator({
                applicationBasePath: tempDirectory,
                verifyDirectoryAccessibility: true,
            });

            expect(() => omittedConfigurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "logs/sub/app.log" }],
            }))).toThrow(LoggerError);

            expect(() => explicitConfigurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "logs/sub/app.log" }],
            }))).toThrow(LoggerError);
        });
    });

    describe("apply — timestampZone validation", () => {
        // Regression: `logging.timestampZone` used to be cast straight to
        // `IanaTimeZone` with `as` and no validation. A typo like
        // `'Europ/London'` passed boot silently. On the first pretty-
        // formatted log write, `PrettyFormatter` called `Instant.atZone(zone)`
        // → `LuxonAdapter.assertValidLuxon` → `InvalidZoneError`. That throw
        // was caught by `AbstractTransport.handle` and routed to
        // `console.error`, leaving every subsequent pretty-formatted record
        // silently dropped — the worst kind of failure: the app is running,
        // there are no application-visible errors, and the logs simply
        // stop appearing.
        //
        // The fix validates the resolved zone eagerly in
        // `LoggerConfigurator.resolveTimestampZone` — same defensive posture
        // as `verifyLogDirectoryIsWritable`. Invalid zones become a fatal
        // `LoggerError` at boot, with a message that names the bad value.

        test("throws LoggerError when timestampZone is not a valid IANA zone — fails fast at boot", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                // Cast required because the brand correctly rejects
                // unchecked strings at compile time — this test
                // exercises the runtime guard that catches the cast.
                timestampZone: "Europ/London" as IanaTimeZone,
            }))).toThrow(LoggerError);
        });

        test("error message names the offending zone so the developer can locate the typo", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                timestampZone: "Bogus/Zone" as IanaTimeZone,
            }))).toThrow(/Bogus\/Zone/u);
        });

        test("error message points the developer at the right config file — not the raw DateTime error", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                timestampZone: "Definitely/NotReal" as IanaTimeZone,
            }))).toThrow(/config\/logging\.ts/u);
        });

        test("rejects an empty string explicitly — never silently treated as the default", () => {
            // An empty string is not the same as "omitted"; it's a real
            // value the user typed. Letting it pass would mean the
            // formatter receives `''` as a zone and fails at first write.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                timestampZone: "" as IanaTimeZone,
            }))).toThrow(LoggerError);
        });

        test("rejects a wrong-case IANA name — canonical case is enforced by the validator", () => {
            // 'europe/london' is recognised by Intl/Luxon but is not
            // the canonical IANA form. Letting it through would
            // leave downstream string comparisons (e.g. checking
            // `zone === 'Europe/London'`) silently broken. The
            // validator surfaces this at boot.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                timestampZone: "europe/london" as IanaTimeZone,
            }))).toThrow(LoggerError);
        });

        test("accepts a valid IANA zone — happy path, regression guard against false positives", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                timestampZone: "Europe/London" as IanaTimeZone,
            }))).not.toThrow();
        });

        test("omitted timestampZone falls back to UTC and does not throw", () => {
            // The default branch must remain valid — if the assertion
            // somehow rejected UTC (e.g. by being run against the raw
            // unbranded type), this would surface immediately.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            expect(() => configurator.apply(logger, makeMinimalConfig({
                // timestampZone deliberately omitted
            }))).not.toThrow();
        });
    });

    describe("apply — queue", () => {
        test("calls setQueueMaxSize on the Logger when queue.maxSize is provided", () => {
            // We can't directly observe the LogQueue's maxSize, so we observe
            // a downstream behaviour: at maxSize 1, two synchronous enqueues
            // produce a drop.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                queue: { maxSize: 1 },
            }));

            const queue = (logger as unknown as { logQueue: { droppedCount(): number } }).logQueue;
            const droppedBefore = queue.droppedCount();

            // Stub processors and transports to keep this focused on queue behaviour.
            logger.setProcessors([]);
            logger.setTransports([new NullTransport()]);

            logger.info("first");
            logger.info("second");
            logger.info("third");

            return logger.flush().then(() => {
                const droppedAfter = queue.droppedCount();
                expect(droppedAfter - droppedBefore).toBeGreaterThan(0);
            });
        });
    });

    describe("apply — masking", () => {
        const HIDDEN = LogSecretMasker.HIDDEN_VALUE;

        /** What one fatal record's context reaches a transport as, under the masking config given. */
        function contextWrittenUnder(masking: unknown, context: Readonly<Record<string, unknown>>, message: string = "m"): {
            readonly message: string | undefined;
            readonly context: unknown;
        }
        {
            const logger = buildLogger();
            const transport = new CapturingTransport();

            new LoggerConfigurator({ applicationBasePath: "/app" }).apply(
                logger,
                makeMinimalConfig(masking === undefined ? {} : { masking: masking } as Partial<LoggingConfigShape>)
            );
            logger.setTransports([transport]).setProcessors([]);
            logger.fatal(message, context);

            return { message: transport.writtenRecords()[0]?.message, context: transport.writtenRecords()[0]?.context };
        }

        function refusalOf(masking: unknown): LoggerError
        {
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            return FailureCapture.thrown(
                () => configurator.apply(buildLogger(), makeMinimalConfig({ masking: masking } as Partial<LoggingConfigShape>)),
                LoggerError
            );
        }

        test("with no masking block, masking is on with the framework's own lists and secrets inside text are replaced", () => {
            const written = contextWrittenUnder(
                undefined,
                { token: "tok_1", newPassword: "hunter2", resetToken: "kept", note: "Bearer abc.def.ghi" },
                "password=hunter2"
            );

            expect(written.context).toEqual({ token: HIDDEN, newPassword: HIDDEN, resetToken: "kept", note: `Bearer ${HIDDEN}` });
            expect(written.message).toBe(`password=${HIDDEN}`);
        });

        test("an empty masking block gives the same defaults as none", () => {
            expect(contextWrittenUnder({}, { token: "tok_1", newPassword: "hunter2" }).context).toEqual({
                token: HIDDEN,
                newPassword: HIDDEN,
            });
        });

        test("enabled: false writes every value as it was logged", () => {
            const written = contextWrittenUnder({ enabled: false }, { token: "tok_1", newPassword: "hunter2" }, "password=hunter2");

            expect(written.context).toEqual({ token: "tok_1", newPassword: "hunter2" });
            expect(written.message).toBe("password=hunter2");
        });

        test("enabled: true is the same as leaving it out", () => {
            expect(contextWrittenUnder({ enabled: true }, { token: "tok_1" }).context).toEqual({ token: HIDDEN });
        });

        test("fields.named replaces the framework's list: only the names the app wrote are hidden by name", () => {
            const written = contextWrittenUnder({ fields: { named: ["pin"] } }, { pin: "1234", token: "tok_1", newPassword: "hunter2" });

            // `newPassword` is still hidden: fields.containing was left out, so its default applies.
            expect(written.context).toEqual({ pin: HIDDEN, token: "tok_1", newPassword: HIDDEN });
        });

        test("fields.containing replaces the framework's list: 'password' is no longer a contained word", () => {
            const written = contextWrittenUnder(
                { fields: { containing: ["token"] } },
                { resetToken: "tok_1", newPassword: "hunter2", secret: "s1" }
            );

            // `secret` is still hidden: fields.named was left out, so its default applies.
            expect(written.context).toEqual({ resetToken: HIDDEN, newPassword: "hunter2", secret: HIDDEN });
        });

        test("empty lists hide no field by name, and secrets inside text are still replaced", () => {
            const written = contextWrittenUnder(
                { fields: { named: [], containing: [] } },
                { token: "tok_1", password: "hunter2", upstream: "https://api:s3cret@pay.example" }
            );

            expect(written.context).toEqual({ token: "tok_1", password: "hunter2", upstream: `https://api:${HIDDEN}@pay.example` });
        });

        test("hideSecretsInText: false leaves text as it is, and fields are still hidden by name", () => {
            const written = contextWrittenUnder(
                { hideSecretsInText: false },
                { token: "tok_1", upstream: "https://api:s3cret@pay.example" },
                "password=hunter2"
            );

            expect(written.context).toEqual({ token: HIDDEN, upstream: "https://api:s3cret@pay.example" });
            expect(written.message).toBe("password=hunter2");
        });

        test("applying a config again replaces the rules of the one before", () => {
            const logger = buildLogger();
            const transport = new CapturingTransport();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({ masking: { enabled: false } }));
            configurator.apply(logger, makeMinimalConfig({ masking: { fields: { named: ["pin"], containing: [] } } }));
            logger.setTransports([transport]).setProcessors([]);
            logger.fatal("m", { pin: "1234", token: "tok_1" });

            expect(transport.writtenRecords()[0]?.context).toEqual({ pin: HIDDEN, token: "tok_1" });
        });

        test.each([
            ["the text 'yes'", "yes"],
            ["the number 1", 1],
            ["null", null],
            ["a list", [true]],
        ])("enabled set to %s is refused, naming the setting", (_kind, value) => {
            expect(refusalOf({ enabled: value }).message).toBe("logging.masking.enabled must be true or false.");
        });

        test.each([
            ["the text 'false'", "false"],
            ["the number 0", 0],
            ["null", null],
        ])("hideSecretsInText set to %s is refused, naming the setting", (_kind, value) => {
            expect(refusalOf({ hideSecretsInText: value }).message).toBe("logging.masking.hideSecretsInText must be true or false.");
        });

        test("fields.named that is one name, not a list, is refused naming the setting", () => {
            expect(refusalOf({ fields: { named: "token" } }).message).toContain("logging.masking.fields.named must be a list of field names");
        });

        test("fields.containing holding an empty word is refused naming the setting, since it would hide every field", () => {
            const refusal = refusalOf({ fields: { containing: ["password", ""] } });

            expect(refusal.message).toContain("logging.masking.fields.containing");
            expect(refusal.message).toContain("names no field");
        });

        test("a list that cannot be read is refused even when masking is turned off", () => {
            const refusal = refusalOf({ enabled: false, fields: { named: [42] } });

            expect(refusal.message).toContain("logging.masking.fields.named");
            expect(refusal.message).toContain("names no field");
        });

        test("a refused masking block leaves the logger's earlier rules in place", () => {
            const logger = buildLogger();
            const transport = new CapturingTransport();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({ masking: { fields: { named: ["pin"], containing: [] } } }));
            FailureCapture.thrown(
                () => configurator.apply(logger, makeMinimalConfig({ masking: { enabled: "no" } } as unknown as Partial<LoggingConfigShape>)),
                LoggerError
            );
            logger.setTransports([transport]).setProcessors([]);
            logger.fatal("m", { pin: "1234" });

            expect(transport.writtenRecords()[0]?.context).toEqual({ pin: HIDDEN });
        });
    });
});
