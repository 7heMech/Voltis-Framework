import { afterEach, describe, expect, test } from "bun:test";

import { LoggerConfigurator } from "@voltis/modules/Logging/Config/LoggerConfigurator";
import { LoggerError } from "@voltis/modules/Logging/Errors/LoggerError";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { ConsoleTransport } from "@voltis/modules/Logging/Transports/ConsoleTransport";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";
import { EnvProcessor } from "@voltis/modules/Logging/Processors/EnvProcessor";
import { MemoryProcessor } from "@voltis/modules/Logging/Processors/MemoryProcessor";
import { TimestampProcessor } from "@voltis/modules/Logging/Processors/TimestampProcessor";
import { IntrospectionProcessor } from "@voltis/modules/Logging/Processors/IntrospectionProcessor";
import { RequestIdProcessor } from "@voltis/modules/Logging/Processors/RequestIdProcessor";
import {
    getGlobalRequestIdProcessor,
    resetGlobalLogger,
} from "@voltis/modules/Logging/GlobalLoggerAccessor";

import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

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
                handle(record) { captured.push(record.message); return Promise.resolve(); },
                handleSync(record) { captured.push(record.message); },
                flush() { return Promise.resolve(); },
                close() { return Promise.resolve(); },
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
                handle(record) { captured.push({ channel: record.channel, level: record.level }); return Promise.resolve(); },
                handleSync(record) { captured.push({ channel: record.channel, level: record.level }); },
                flush() { return Promise.resolve(); },
                close() { return Promise.resolve(); },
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
    });

    describe("apply — transport construction", () => {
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
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app/base" });

            configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "storage/logs/app.log" }],
            }));

            const transports = (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
            expect(transports[0]).toBeInstanceOf(FileTransport);
            expect((transports[0] as FileTransport).path).toBe("/app/base/storage/logs/app.log");
        });

        test("preserves an absolute path verbatim instead of joining it under applicationBasePath", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app/base" });

            configurator.apply(logger, makeMinimalConfig({
                transports: [{ driver: "file", path: "/var/log/voltis.log" }],
            }));

            const transports = (logger as unknown as { transports: ReadonlyArray<unknown> }).transports;
            expect((transports[0] as FileTransport).path).toBe("/var/log/voltis.log");
        });

        test("constructs a RotatingFileTransport with the daily strategy by default", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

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
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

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

    describe("apply — processors", () => {
        test("default processor set is [EnvProcessor, RequestIdProcessor] (env on, requestId on)", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({}));

            const processors = (logger as unknown as { processors: ReadonlyArray<unknown> }).processors;

            expect(processors).toHaveLength(2);
            expect(processors[0]).toBeInstanceOf(EnvProcessor);
            expect(processors[1]).toBeInstanceOf(RequestIdProcessor);
        });

        test("registers processors in the documented order: timestamp, env, memory, requestId, introspection", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                processors: {
                    timestamp: true,
                    env: true,
                    memory: true,
                    requestId: true,
                    introspection: true,
                },
            }));

            const processors = (logger as unknown as { processors: ReadonlyArray<unknown> }).processors;

            expect(processors[0]).toBeInstanceOf(TimestampProcessor);
            expect(processors[1]).toBeInstanceOf(EnvProcessor);
            expect(processors[2]).toBeInstanceOf(MemoryProcessor);
            expect(processors[3]).toBeInstanceOf(RequestIdProcessor);
            expect(processors[4]).toBeInstanceOf(IntrospectionProcessor);
        });

        test("env: false disables EnvProcessor entirely", () => {
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({
                processors: { env: false, requestId: false },
            }));

            const processors = (logger as unknown as { processors: ReadonlyArray<unknown> }).processors;
            expect(processors).toHaveLength(0);
        });

        test("the same RequestIdProcessor instance is published to the global slot for HTTP middleware to use", () => {
            // The middleware must enter request-id frames using the *exact*
            // instance the configured processor reads from — otherwise log
            // calls inside the request would not see the id.
            const logger = buildLogger();
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });

            configurator.apply(logger, makeMinimalConfig({}));

            const processors = (logger as unknown as { processors: ReadonlyArray<unknown> }).processors;
            const requestIdProcessor = processors.find((p) => p instanceof RequestIdProcessor);

            expect(requestIdProcessor).toBeDefined();
            expect(getGlobalRequestIdProcessor()).toBe(requestIdProcessor);
            expect(configurator.requestIdProcessor).toBe(requestIdProcessor);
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
});
