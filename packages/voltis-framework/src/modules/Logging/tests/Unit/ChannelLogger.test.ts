import { describe, expect, test } from "bun:test";

import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

function buildLogger(): { logger: Logger; transport: CapturingTransport }
{
    const transport = new CapturingTransport();

    const logger = new Logger({
        minimumLevel: LogLevel.DEBUG,
        defaultChannel: "default",
        transports: [transport],
        processors: [],
        queueMaxSize: 100,
    });

    return { logger: logger, transport: transport };
}

describe("ChannelLogger", () => {
    describe("name", () => {
        test("exposes the channel name verbatim", () => {
            const { logger } = buildLogger();

            expect(logger.channel("Billing").name).toBe("Billing");
            expect(logger.channel("HTTP").name).toBe("HTTP");
        });
    });

    describe("level methods", () => {
        test("each level method dispatches a record on the channel's name", async () => {
            const { logger, transport } = buildLogger();

            const billing = logger.channel("Billing");
            billing.debug("d");
            billing.info("i");
            billing.notice("n");
            billing.warn("w");
            billing.error("e");

            await logger.flush();

            const records = transport.records();
            expect(records.map((r) => r.channel)).toEqual(["Billing", "Billing", "Billing", "Billing", "Billing"]);
            expect(records.map((r) => r.level)).toEqual([
                LogLevel.DEBUG,
                LogLevel.INFO,
                LogLevel.NOTICE,
                LogLevel.WARN,
                LogLevel.ERROR,
            ]);
        });

        test("threads the optional context object through to the record verbatim", async () => {
            const { logger, transport } = buildLogger();

            logger.channel("Orders").info("Order created", { orderId: 42, amount: 19.99 });

            await logger.flush();

            expect(transport.records()[0]?.context).toEqual({ orderId: 42, amount: 19.99 });
        });
    });

    describe("fatal", () => {
        test("writes the record synchronously without going through the queue", () => {
            // Fatal is a contract: the record lands before the call returns
            // so the message is guaranteed even if the process exits next tick.
            const { logger, transport } = buildLogger();

            logger.channel("Worker").fatal("Job processor crashed");

            expect(transport.records().map((r) => r.message)).toEqual(["Job processor crashed"]);
            expect(transport.records()[0]?.channel).toBe("Worker");
        });

        test("calls process.exit with the requested code when { exit: true, exitCode: N } is passed", () => {
            // The exit option is the userland-facing API for an immediate
            // termination after a guaranteed-written fatal record.
            const originalProcessExit = process.exit;
            const exitInvocations: number[] = [];

            process.exit = function(code?: number | string | null): never {
                exitInvocations.push(typeof code === "number" ? code : 1);
                throw new Error("process.exit was called");
            } as typeof process.exit;

            try
            {
                const { logger } = buildLogger();

                expect(() => logger.channel("Worker").fatal(
                    "Unrecoverable",
                    { error: "db lost" },
                    { exit: true, exitCode: 2 }
                )).toThrow("process.exit was called");

                expect(exitInvocations).toEqual([2]);
            }
            finally
            {
                process.exit = originalProcessExit;
            }
        });

        test("defaults to exit code 1 when exit is true and exitCode is omitted", () => {
            const originalProcessExit = process.exit;
            const exitInvocations: number[] = [];

            process.exit = function(code?: number | string | null): never {
                exitInvocations.push(typeof code === "number" ? code : 1);
                throw new Error("process.exit was called");
            } as typeof process.exit;

            try
            {
                const { logger } = buildLogger();

                expect(() => logger.channel("Worker").fatal("dying", undefined, { exit: true }))
                    .toThrow("process.exit was called");

                expect(exitInvocations).toEqual([1]);
            }
            finally
            {
                process.exit = originalProcessExit;
            }
        });

        test("does not call process.exit when options are omitted", () => {
            const originalProcessExit = process.exit;
            let exitInvocations = 0;
            process.exit = function(): never {
                exitInvocations++;
                throw new Error("unexpected exit");
            } as typeof process.exit;

            try
            {
                const { logger } = buildLogger();

                logger.channel("Worker").fatal("recoverable-event");

                expect(exitInvocations).toBe(0);
            }
            finally
            {
                process.exit = originalProcessExit;
            }
        });
    });
});
