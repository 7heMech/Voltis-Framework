import { describe, expect, test } from "bun:test";

import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import {
    CannotWriteImmediatelyTransport,
    CapturingTransport,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The queue overflow diagnostic is wired through Logger.createQueue so a real
 * Application can see the warning in its log file rather than just on stderr.
 * This integration test verifies that contract end-to-end.
 */
describe("Queue overflow diagnostic (integration)", () => {
    test("queue overflow surfaces as an ERROR record on the Application channel through the configured transports", async () => {
        // The Logger wires `onOverflow` to dispatchFromChannelSync on the
        // 'Application' channel at ERROR. That sync call goes through the
        // *exact same transports* the rest of the framework uses, so an
        // operator will see "queue overflowed" in their log file alongside
        // every other framework record. ERROR is used (not WARN) so the
        // diagnostic is never silenced by `framework: { level: 'error' }` config.
        const transport = new CapturingTransport();

        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [transport],
            processors: [],
            queueMaxSize: 2,
        });

        // Enqueue more than the cap to force drops.
        for (let index = 0; index < 5; index++)
        {
            logger.info(`burst-${index}`);
        }

        await logger.flush();

        const overflowDiagnostics = transport.records().filter((record) => {
            return record.channel === "Application"
                && record.level === LogLevel.ERROR
                && record.message.includes("Log queue overflow");
        });

        expect(overflowDiagnostics).toHaveLength(1);
        expect(overflowDiagnostics[0]?.message).toContain("3 record(s) dropped this cycle");
        expect(overflowDiagnostics[0]?.message).toContain("3 total");
        expect(overflowDiagnostics[0]?.message).toContain("Increase queue.maxSize");
    });

    test("the diagnostic reaches a transport that cannot write immediately, through handle(), after the records that survived", async () => {
        // The diagnostic is written immediately, from the end of the drain
        // that dropped the records. A transport that answers NotWritten,
        // such as one reporting to an error tracker, is handed it from the
        // queue, so an app with only such a transport still learns its
        // queue overflowed.
        const transport = new CannotWriteImmediatelyTransport();

        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [transport],
            processors: [],
            queueMaxSize: 2,
        });

        for (let index = 0; index < 5; index++)
        {
            logger.info(`burst-${index}`);
        }

        await logger.flush();

        expect(transport.handed.map((record) => record.message)).toEqual([
            "burst-3",
            "burst-4",
            "Log queue overflow: 3 record(s) dropped this cycle (3 total). " +
            "Increase queue.maxSize in config/logging.ts to prevent data loss.",
        ]);
        expect(transport.handed[2]?.channel).toBe("Application");
        expect(transport.handed[2]?.level).toBe(LogLevel.ERROR);
    });

    test("does not emit a diagnostic when no records were dropped during the drain", async () => {
        const transport = new CapturingTransport();

        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [transport],
            processors: [],
            queueMaxSize: 100,
        });

        for (let index = 0; index < 5; index++)
        {
            logger.info(`record-${index}`);
        }

        await logger.flush();

        const overflowDiagnostics = transport.records().filter((record) => {
            return record.channel === "Application" && record.message.includes("Log queue overflow");
        });

        expect(overflowDiagnostics).toHaveLength(0);
    });
});
