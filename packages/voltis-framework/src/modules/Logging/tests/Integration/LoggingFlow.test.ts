import { afterEach, describe, expect, test } from "bun:test";

import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { LoggerConfigurator } from "#voltis/modules/Logging/Config/LoggerConfigurator";
import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { resetGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

/**
 * End-to-end test for the dispatch pipeline: log call → level gate →
 * processors → queue → transport. Avoids touching the global Logger slot
 * (constructed locally) so tests stay fully isolated.
 */
describe("Logging dispatch pipeline (integration)", () => {
    afterEach(() => {
        clearGlobalConfigState();
        resetGlobalLogger();
    });

    test("a log call flows through every configured processor and lands on every transport in order", async () => {
        // The full happy path: env processor reads config, request id processor
        // attaches the per-request id, and the record fans out to two
        // transports (one user-facing, one durable).
        const configRepository = new ConfigRepository();
        configRepository.set("app.environment", "production");
        installTestConfigRepository(configRepository);

        const consoleTransport = new CapturingTransport();
        const fileTransport = new CapturingTransport();

        const logger = new Logger({
            minimumLevel: LogLevel.INFO,
            defaultChannel: "Voltis",
            transports: [consoleTransport, fileTransport],
            processors: [],
            queueMaxSize: 100,
        });

        const configurator = new LoggerConfigurator({
            applicationBasePath: "/app",
            verifyDirectoryAccessibility: false,
        });
        const loggingConfig: LoggingConfigShape = {
            level: "info",
            default: "app",
            channels: [{ name: "app" }],
            transports: [{ driver: "null" }],
            processors: { env: true, requestId: true },
        };

        configurator.apply(logger, loggingConfig);
        // The configurator replaces transports — restore our capturing pair.
        logger.setTransports([consoleTransport, fileTransport]);

        // Run inside a request frame so the request id processor attaches an id.
        await configurator.requestIdProcessor.runWithRequestId("req-42", async () => {
            logger.channel("Billing").info("Charge succeeded", { invoiceId: 7 });
            await logger.flush();
        });

        // Both transports observed exactly the same record, with both
        // processors having stamped the extra fields.
        for (const transport of [consoleTransport, fileTransport])
        {
            const record = transport.records()[0];
            expect(record).toBeDefined();
            expect(record!.channel).toBe("Billing");
            expect(record!.message).toBe("Charge succeeded");
            expect(record!.context).toEqual({ invoiceId: 7 });
            expect(record!.extra.env).toBe("production");
            expect(record!.extra.requestId).toBe("req-42");
        }
    });

    test("level gate drops records below the minimum so transports never see them", async () => {
        installTestConfigRepository(new ConfigRepository());

        const transport = new CapturingTransport();
        const logger = new Logger({
            minimumLevel: LogLevel.WARN,
            defaultChannel: "Voltis",
            transports: [transport],
            processors: [],
            queueMaxSize: 100,
        });

        logger.info("dropped");
        logger.warn("kept");
        logger.error("kept");

        await logger.flush();

        expect(transport.records().map((r) => r.message)).toEqual(["kept", "kept"]);
    });

    test("framework.level lowers verbosity for framework channels without quieting userland channels", async () => {
        installTestConfigRepository(new ConfigRepository());

        const transport = new CapturingTransport();
        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Voltis",
            transports: [transport],
            processors: [],
            queueMaxSize: 100,
        });

        logger.setFrameworkLevel(LogLevel.WARN);

        logger.channel("Router").debug("framework-debug-suppressed");
        logger.channel("Router").error("framework-error-kept");
        logger.channel("Billing").debug("userland-debug-kept");

        await logger.flush();

        expect(transport.records().map((r) => `${r.channel}:${r.message}`)).toEqual([
            "Router:framework-error-kept",
            "Billing:userland-debug-kept",
        ]);
    });
});
