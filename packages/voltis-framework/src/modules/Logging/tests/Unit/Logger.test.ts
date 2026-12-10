import { describe, expect, spyOn, test } from "bun:test";

import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { RequestIdProcessor } from "@voltis/modules/Logging/Processors/RequestIdProcessor";
import { ConsoleTransport } from "@voltis/modules/Logging/Transports/ConsoleTransport";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";
import { DailyRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
import {
    CannotWriteImmediatelyTransport,
    CapturingTransport,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

function buildLogger(options?: Partial<{
    minimumLevel: LogLevel;
    defaultChannel: string;
    transports: readonly TransportContract[];
    processors: readonly ProcessorContract[];
    queueMaxSize: number;
}>): { logger: Logger; transport: CapturingTransport }
{
    const transport = new CapturingTransport();

    const logger = new Logger({
        minimumLevel: options?.minimumLevel ?? LogLevel.DEBUG,
        defaultChannel: options?.defaultChannel ?? "Test",
        transports: options?.transports ?? [transport],
        processors: options?.processors ?? [],
        queueMaxSize: options?.queueMaxSize ?? 100,
    });

    return { logger: logger, transport: transport };
}

/** A transport whose every write fails, as one whose disk is full or whose log folder cannot be written does. */
class RejectingTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.DEBUG;
    public readonly bubble: boolean = true;

    public handle(): Promise<void>
    {
        return Promise.reject(new Error("the log file could not be written"));
    }

    public writeImmediately(): ImmediateWriteOutcome
    {
        throw new Error("the log file could not be written");
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }
}

/**
 * Logs through `logRecords` on a logger with `transports`, lets the queue
 * drain, and hands back each line the logger wrote to stderr itself. The
 * failing transport's own diagnostic goes through `console.error`, which is
 * silenced, so only the lines about lost records are returned.
 */
async function stderrLinesWrittenWhile(
    transports: readonly TransportContract[],
    logRecords: (logger: Logger) => void,
    minimumLevel: LogLevel = LogLevel.DEBUG
): Promise<readonly string[]>
{
    const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);

    try
    {
        const { logger } = buildLogger({ transports: transports, minimumLevel: minimumLevel });

        logRecords(logger);
        await logger.flush();

        return stderrWrite.mock.calls.map((writeArguments) => String(writeArguments[0]));
    }
    finally
    {
        stderrWrite.mockRestore();
        consoleError.mockRestore();
    }
}

/** Where an application calls `fatal()`: on the logger, and on a channel. Both must behave alike. */
type FatalEntryPoint = {
    readonly name: string;
    readonly channelName: string;
    readonly logFatal: (
        logger: Logger,
        message: string,
        context?: Readonly<Record<string, unknown>>,
        options?: { readonly exit?: boolean; readonly exitCode?: number }
    ) => void;
};

const FATAL_ENTRY_POINTS: FatalEntryPoint[] = [
    {
        name: "Logger.fatal()",
        channelName: "Test",
        logFatal: function(logger, message, context, options)
        {
            logger.fatal(message, context, options);
        },
    },
    {
        name: "a channel's fatal()",
        channelName: "Billing",
        logFatal: function(logger, message, context, options)
        {
            logger.channel("Billing").fatal(message, context, options);
        },
    },
];

describe("Logger", () => {
    describe("level convenience methods", () => {
        test("each method emits a record at its corresponding level", async () => {
            const { logger, transport } = buildLogger();

            logger.debug("d");
            logger.info("i");
            logger.notice("n");
            logger.warn("w");
            logger.error("e");

            await logger.flush();

            const levels = transport.records().map((record) => record.level);
            expect(levels).toEqual([
                LogLevel.DEBUG,
                LogLevel.INFO,
                LogLevel.NOTICE,
                LogLevel.WARN,
                LogLevel.ERROR,
            ]);
        });

        test("attaches context verbatim and stamps the configured default channel", async () => {
            const { logger, transport } = buildLogger({ defaultChannel: "app" });

            logger.info("Charging invoice", { invoiceId: 7, attempt: 3 });

            await logger.flush();

            const record = transport.records()[0];
            expect(record).toBeDefined();
            expect(record!.channel).toBe("app");
            expect(record!.context).toEqual({ invoiceId: 7, attempt: 3 });
        });

        test("captures the context at the call: a change made before the queue drains does not reach the record, and an Error in it stays the same object", async () => {
            const { logger, transport } = buildLogger();
            const failure = new Error("boom");
            const context = { invoice: { id: 7, status: "open" }, error: failure };

            logger.info("Charging invoice", context);
            context.invoice.status = "charged";

            await logger.flush();

            const record = transport.records()[0];
            expect(record!.context).toEqual({ invoice: { id: 7, status: "open" }, error: failure });
            expect((record!.context as { error: unknown }).error).toBe(failure);
        });
    });

    describe("level gate", () => {
        test("drops records below the configured minimum level", async () => {
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.WARN });

            logger.debug("dropped-debug");
            logger.info("dropped-info");
            logger.warn("kept-warn");
            logger.error("kept-error");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "kept-warn",
                "kept-error",
            ]);
        });

        test("setting minimum level to SILENT suppresses every record regardless of level", async () => {
            // SILENT (0) as a *minimum* must not let `record.level >= 0` pass —
            // it is the explicit "no output" sentinel.
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.SILENT });

            logger.debug("d");
            logger.info("i");
            logger.error("e");
            logger.fatal("f");

            await logger.flush();

            expect(transport.records()).toHaveLength(0);
        });

        test("framework level gate applies only to reserved framework channels", async () => {
            // Userland set framework: 'warn' but global level: 'debug'. Userland
            // channels stay verbose; framework channels drop debug/info.
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.DEBUG });
            logger.setFrameworkLevel(LogLevel.WARN);

            logger.channel("HTTP").debug("framework-debug-suppressed");
            logger.channel("HTTP").warn("framework-warn-kept");
            logger.channel("app").debug("userland-debug-kept");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "framework-warn-kept",
                "userland-debug-kept",
            ]);
        });

        test("setting framework level to SILENT suppresses all framework channels", async () => {
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.DEBUG });
            logger.setFrameworkLevel(LogLevel.SILENT);

            logger.channel("HTTP").error("suppressed-by-framework-silent");
            logger.channel("Kernel").fatal("suppressed-fatal");
            logger.channel("app").info("userland-still-emitted");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "userland-still-emitted",
            ]);
        });
    });

    describe("per-channel level gating", () => {
        test("a channel with a debug override passes DEBUG records even when the global minimum is warn", async () => {
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.WARN });
            logger.setChannelLevels(new Map([["Billing", LogLevel.DEBUG]]));

            logger.channel("Billing").debug("billing-debug-kept");
            logger.channel("Billing").info("billing-info-kept");
            logger.channel("app").debug("app-debug-suppressed");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "billing-debug-kept",
                "billing-info-kept",
            ]);
        });

        test("a channel with an error override suppresses warn records even when the global minimum is debug", async () => {
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.DEBUG });
            logger.setChannelLevels(new Map([["Payments", LogLevel.ERROR]]));

            logger.channel("Payments").debug("payments-debug-suppressed");
            logger.channel("Payments").warn("payments-warn-suppressed");
            logger.channel("Payments").error("payments-error-kept");
            logger.channel("app").debug("app-debug-kept");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "payments-error-kept",
                "app-debug-kept",
            ]);
        });

        test("a channel without an override falls back to the global minimum level", async () => {
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.WARN });
            logger.setChannelLevels(new Map([["Billing", LogLevel.DEBUG]]));

            logger.channel("Orders").debug("orders-debug-suppressed");
            logger.channel("Orders").warn("orders-warn-kept");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "orders-warn-kept",
            ]);
        });

        test("setChannelLevels with an empty map clears all overrides and channels fall back to global minimum", async () => {
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.WARN });
            logger.setChannelLevels(new Map([["Billing", LogLevel.DEBUG]]));

            // Confirm override is active.
            logger.channel("Billing").debug("before-clear");
            await logger.flush();
            expect(transport.records()).toHaveLength(1);

            // Clear all overrides — Billing should now obey the global WARN minimum.
            logger.setChannelLevels(new Map());
            logger.channel("Billing").debug("after-clear-suppressed");
            logger.channel("Billing").warn("after-clear-kept");
            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "before-clear",
                "after-clear-kept",
            ]);
        });

        test("a channel override of silent suppresses all records for that channel", async () => {
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.DEBUG });
            logger.setChannelLevels(new Map([["Noisy", LogLevel.SILENT]]));

            logger.channel("Noisy").fatal("suppressed-even-fatal");
            logger.channel("app").info("app-still-emitted");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "app-still-emitted",
            ]);
        });

        test("channel override takes precedence over framework level for non-framework channels", async () => {
            // Framework level only applies to reserved framework channels.
            // A userland channel with its own override must use that override,
            // not the framework level.
            const { logger, transport } = buildLogger({ minimumLevel: LogLevel.INFO });
            logger.setFrameworkLevel(LogLevel.ERROR);
            logger.setChannelLevels(new Map([["Billing", LogLevel.DEBUG]]));

            logger.channel("Billing").debug("billing-debug-kept");
            logger.channel("HTTP").debug("framework-debug-suppressed-by-framework-level");
            logger.channel("HTTP").error("framework-error-kept");

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual([
                "billing-debug-kept",
                "framework-error-kept",
            ]);
        });
    });

    describe("channels", () => {
        test("returns the same ChannelLogger instance for the same name (cached)", () => {
            // The cache keeps allocations off the hot path — repeated
            // `log().channel('HTTP').info(...)` calls must reuse one instance.
            const { logger } = buildLogger();

            const first = logger.channel("Billing");
            const second = logger.channel("Billing");

            expect(first).toBe(second);
        });

        test("returns distinct ChannelLogger instances for different names", () => {
            const { logger } = buildLogger();

            const billing = logger.channel("Billing");
            const orders = logger.channel("Orders");

            expect(billing).not.toBe(orders);
            expect(billing.name).toBe("Billing");
            expect(orders.name).toBe("Orders");
        });

        test("records dispatched via channel carry that channel name on the record", async () => {
            const { logger, transport } = buildLogger();

            logger.channel("Database").warn("Slow query");

            await logger.flush();

            expect(transport.records()[0]?.channel).toBe("Database");
        });
    });

    describe("processors", () => {
        test("runs every processor in registration order before the record reaches a transport", async () => {
            const orderRecorder: string[] = [];

            class FirstProcessor implements ProcessorContract
            {
                public process(record: LogRecord): LogRecord
                {
                    orderRecorder.push("first");
                    record.extra.firstSeen = true;
                    return record;
                }
            }

            class SecondProcessor implements ProcessorContract
            {
                public process(record: LogRecord): LogRecord
                {
                    orderRecorder.push("second");
                    record.extra.secondSeen = true;
                    return record;
                }
            }

            const { logger, transport } = buildLogger({
                processors: [new FirstProcessor(), new SecondProcessor()],
            });

            logger.info("hello");

            await logger.flush();

            expect(orderRecorder).toEqual(["first", "second"]);
            expect(transport.records()[0]?.extra).toMatchObject({
                firstSeen: true,
                secondSeen: true,
            });
        });

        test("addProcessor appends after existing processors without replacing them", async () => {
            class TaggingProcessor implements ProcessorContract
            {
                public constructor(private readonly tag: string) {}
                public process(record: LogRecord): LogRecord
                {
                    const existingTags = (record.extra.tags as string[] | undefined) ?? [];
                    record.extra.tags = [...existingTags, this.tag];
                    return record;
                }
            }

            const { logger, transport } = buildLogger({
                processors: [new TaggingProcessor("a")],
            });

            logger.addProcessor(new TaggingProcessor("b"));
            logger.info("tagged");

            await logger.flush();

            expect(transport.records()[0]?.extra.tags).toEqual(["a", "b"]);
        });

        test("processor failure during sync dispatch (fatal) still writes the record using partial enrichment", () => {
            // `runProcessors` is wrapped in try-catch on the sync path so a
            // throwing processor can never block fatal() from reaching the
            // transports — the documented `fatal()` guarantee depends on this.
            const originalErrorWriter = console.error;
            console.error = function() { /* swallow diagnostic */ };

            try
            {
                class ThrowingProcessor implements ProcessorContract
                {
                    public process(): LogRecord
                    {
                        throw new Error("processor exploded");
                    }
                }

                const { logger, transport } = buildLogger({
                    processors: [new ThrowingProcessor()],
                });

                logger.fatal("must-still-land");

                expect(transport.records().map((r) => r.message)).toEqual(["must-still-land"]);
            }
            finally
            {
                console.error = originalErrorWriter;
            }
        });
    });

    describe("transports", () => {
        test("addTransport appends to the existing transport list without replacing it", async () => {
            const { logger, transport: original } = buildLogger();
            const additional = new CapturingTransport();
            logger.addTransport(additional);

            logger.info("fanned-out");

            await logger.flush();

            expect(original.records().map((r) => r.message)).toEqual(["fanned-out"]);
            expect(additional.records().map((r) => r.message)).toEqual(["fanned-out"]);
        });

        test("setTransports replaces the entire list — previous transports stop receiving records", async () => {
            const { logger, transport: original } = buildLogger();
            const replacement = new CapturingTransport();

            logger.setTransports([replacement]);
            logger.info("only-replacement");

            await logger.flush();

            expect(original.records()).toHaveLength(0);
            expect(replacement.records()).toHaveLength(1);
        });

        test("each transport's own minimumLevel acts as a per-transport gate", async () => {
            // Architectural pattern: keep console verbose, persist warnings only.
            class WarnOnlyTransport extends CapturingTransport
            {
                public override readonly minimumLevel: LogLevel = LogLevel.WARN;
            }

            const allLevelsTransport = new CapturingTransport();
            const warnOnlyTransport = new WarnOnlyTransport();

            const logger = new Logger({
                minimumLevel: LogLevel.DEBUG,
                defaultChannel: "Test",
                transports: [allLevelsTransport, warnOnlyTransport],
                processors: [],
                queueMaxSize: 100,
            });

            logger.debug("d");
            logger.info("i");
            logger.warn("w");
            logger.error("e");

            await logger.flush();

            expect(allLevelsTransport.records().map((r) => r.message)).toEqual(["d", "i", "w", "e"]);
            expect(warnOnlyTransport.records().map((r) => r.message)).toEqual(["w", "e"]);
        });

        test("bubble: false on a transport stops fan-out — later transports do not see the record", async () => {
            class StoppingTransport extends CapturingTransport
            {
                public override readonly bubble: boolean = false;
            }

            const stopper = new StoppingTransport();
            const downstream = new CapturingTransport();

            const logger = new Logger({
                minimumLevel: LogLevel.DEBUG,
                defaultChannel: "Test",
                transports: [stopper, downstream],
                processors: [],
                queueMaxSize: 100,
            });

            logger.warn("only-handled-once");

            await logger.flush();

            expect(stopper.records()).toHaveLength(1);
            expect(downstream.records()).toHaveLength(0);
        });

        test("a transport rejection does not block subsequent transports from receiving the record", async () => {
            // A misbehaving transport must never poison the fan-out for healthy
            // ones. Production sets `bubble: true` to keep the file backup
            // alive even when the HTTP shipper is down.
            const originalErrorWriter = console.error;
            console.error = function() { /* swallow diagnostic */ };

            try
            {
                class FailingTransport implements TransportContract
                {
                    public readonly minimumLevel: LogLevel = LogLevel.DEBUG;
                    public readonly bubble: boolean = true;
                    public handle(): Promise<void> { return Promise.reject(new Error("boom")); }
                    public writeImmediately(): ImmediateWriteOutcome { throw new Error("boom"); }
                    public flush(): Promise<void> { return Promise.resolve(); }
                    public close(): Promise<void> { return Promise.resolve(); }
                }

                const downstream = new CapturingTransport();

                const logger = new Logger({
                    minimumLevel: LogLevel.DEBUG,
                    defaultChannel: "Test",
                    transports: [new FailingTransport(), downstream],
                    processors: [],
                    queueMaxSize: 100,
                });

                logger.error("must-reach-downstream");

                await logger.flush();

                expect(downstream.records().map((r) => r.message)).toEqual(["must-reach-downstream"]);
            }
            finally
            {
                console.error = originalErrorWriter;
            }
        });
    });

    describe("an error record no transport took", () => {
        // A transport that fails is reported by naming the transport, never
        // what the record said. When every transport fails, that alone
        // would lose the error with its log, so the record goes to stderr.

        test("an error record whose only transport fails is written to stderr, with its level, channel, message and the error it carried", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                logger.channel("Billing").error("Charging the card failed.", { error: new RangeError("amount out of range") });
            });

            expect(lines).toEqual([
                "[Voltis][Logging] No transport wrote this ERROR record on channel 'Billing', so it is written here: " +
                "Charging the card failed. (RangeError: amount out of range)\n",
            ]);
        });

        test("a record with no error in its context is written with its message alone", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                logger.error("The nightly export did not run.");
            });

            expect(lines).toEqual([
                "[Voltis][Logging] No transport wrote this ERROR record on channel 'Test', so it is written here: " +
                "The nightly export did not run.\n",
            ]);
        });

        test("an error record another transport took is not written to stderr, since it was not lost", async () => {
            const taking = new CapturingTransport();
            const lines = await stderrLinesWrittenWhile([new RejectingTransport(), taking], (logger) => {
                logger.error("kept by the second transport");
            });

            expect(taking.records().map((record) => record.message)).toEqual(["kept by the second transport"]);
            expect(lines).toEqual([]);
        });

        test("a record below error level is not written to stderr, so a log file that cannot be written does not flood it", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                logger.debug("debug detail");
                logger.info("routine line");
                logger.notice("worth a look");
                logger.warn("getting close to a limit");
            });

            expect(lines).toEqual([]);
        });

        test("a null transport beside the failing one does not count as having taken the record", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport(), new NullTransport()], (logger) => {
                logger.error("discarded by the null transport");
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain("discarded by the null transport");
        });

        test("an error record handed only to a null transport is not written to stderr: nothing failed, and discarding it was configured", async () => {
            const lines = await stderrLinesWrittenWhile([new NullTransport()], (logger) => {
                logger.error("discarded on purpose");
            });

            expect(lines).toEqual([]);
        });

        test("the line hides the secrets the masking rules name, in the message and in the error it carried", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                logger.error("Login failed: password=hunter2", { error: new Error("connect postgres://app:s3cret@db.internal/app") });
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).not.toContain("hunter2");
            expect(lines[0]).not.toContain("s3cret");
            expect(lines[0]).toContain("password=[hidden]");
            expect(lines[0]).toContain("postgres://app:[hidden]@db.internal/app");
        });

        test("the line is escaped as a log line is, so a line break in the message cannot add a line of its own", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                logger.error("first line\nFORGED second line");
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain("first line\\nFORGED second line");
            expect((lines[0] as string).match(/\n/g)).toHaveLength(1);
        });
    });

    describe("fatal sync escape hatch", () => {
        test("writes synchronously — record is observed before flush awaits", () => {
            const { logger, transport } = buildLogger();

            logger.fatal("synchronous-write");

            // No flush, no await — fatal() bypasses the queue entirely.
            expect(transport.records().map((r) => r.message)).toEqual(["synchronous-write"]);
        });

        test("calls process.exit with the requested exit code when { exit: true } is passed", () => {
            // We hijack process.exit so the test does not actually terminate
            // the runner. The thrown sentinel verifies the call site reached
            // process.exit and bubbled out (fatal()'s try-finally is the
            // guarantee being tested here).
            const originalProcessExit = process.exit;
            const exitInvocations: number[] = [];

            process.exit = function(code?: number | string | null): never {
                exitInvocations.push(typeof code === "number" ? code : 1);
                throw new Error("process.exit was called");
            } as typeof process.exit;

            try
            {
                const { logger, transport } = buildLogger();

                expect(() => logger.fatal("dying-now", undefined, { exit: true, exitCode: 42 }))
                    .toThrow("process.exit was called");

                expect(exitInvocations).toEqual([42]);
                expect(transport.records().map((r) => r.message)).toEqual(["dying-now"]);
            }
            finally
            {
                process.exit = originalProcessExit;
            }
        });

        test("default exit code is 1 when { exit: true } is passed without exitCode", () => {
            const originalProcessExit = process.exit;
            const exitInvocations: number[] = [];

            process.exit = function(code?: number | string | null): never {
                exitInvocations.push(typeof code === "number" ? code : 1);
                throw new Error("process.exit was called");
            } as typeof process.exit;

            try
            {
                const { logger } = buildLogger();

                expect(() => logger.fatal("dying", undefined, { exit: true }))
                    .toThrow("process.exit was called");

                expect(exitInvocations).toEqual([1]);
            }
            finally
            {
                process.exit = originalProcessExit;
            }
        });

        test("does not call process.exit when options are omitted or { exit: false }", () => {
            const originalProcessExit = process.exit;
            let exitInvocations = 0;
            process.exit = function(): never {
                exitInvocations++;
                throw new Error("unexpected exit");
            } as typeof process.exit;

            try
            {
                const { logger } = buildLogger();

                logger.fatal("recoverable");
                logger.fatal("also-recoverable", undefined, { exit: false });

                expect(exitInvocations).toBe(0);
            }
            finally
            {
                process.exit = originalProcessExit;
            }
        });

        test("still calls process.exit when the sync dispatch itself throws — try-finally is unconditional", () => {
            // If a processor throws and somehow propagates past the inner
            // try-catch, the outer try-finally in fatal() must still terminate
            // the process. Models the documented "always exits" guarantee.
            const originalProcessExit = process.exit;
            const originalErrorWriter = console.error;
            const exitInvocations: number[] = [];

            process.exit = function(code?: number | string | null): never {
                exitInvocations.push(typeof code === "number" ? code : 1);
                throw new Error("process.exit was called");
            } as typeof process.exit;
            console.error = function() { /* swallow */ };

            try
            {
                // Sabotage by removing transports after construction so
                // writeImmediatelyThroughTransports runs an empty loop (no thrower
                // available) — instead, install a transport whose writeImmediately
                // throws unconditionally. The error will be swallowed inside
                // writeImmediatelyThroughTransports, so we use a different vector: a
                // throwing channel-cache lookup. We can simulate a pre-exit
                // failure by passing a custom processor that throws and then
                // verifying exit still fires.
                class ThrowingProcessor implements ProcessorContract
                {
                    public process(): LogRecord
                    {
                        throw new Error("processor exploded");
                    }
                }

                const { logger } = buildLogger({
                    processors: [new ThrowingProcessor()],
                });

                expect(() => logger.fatal("must-exit-anyway", undefined, { exit: true }))
                    .toThrow("process.exit was called");

                expect(exitInvocations).toEqual([1]);
            }
            finally
            {
                process.exit = originalProcessExit;
                console.error = originalErrorWriter;
            }
        });
    });

    describe.each(FATAL_ENTRY_POINTS)("a fatal record no transport wrote immediately, logged through $name", (entryPoint) => {
        // fatal() is called when the process is about to end. A record
        // that is only in a failed transport, or only in the queue, would
        // be lost with it, so the logger writes it to stderr before
        // fatal() returns or exits.

        test("is written to stderr when every transport fails, with its level, channel, message and the error it carried", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                entryPoint.logFatal(logger, "The ledger is out of balance.", { error: new RangeError("the totals differ") });
            });

            expect(lines).toEqual([
                `[Voltis][Logging] No transport wrote this FATAL record on channel '${entryPoint.channelName}' immediately, ` +
                "so it is written here: The ledger is out of balance. (RangeError: the totals differ)\n",
            ]);
        });

        test("is written to stderr when its only transport cannot write immediately, and that transport is still handed it from the queue", async () => {
            const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
            const lines = await stderrLinesWrittenWhile([cannotWriteImmediately], (logger) => {
                entryPoint.logFatal(logger, "handed on later");
            });

            expect(lines).toEqual([
                `[Voltis][Logging] No transport wrote this FATAL record on channel '${entryPoint.channelName}' immediately, ` +
                "so it is written here: handed on later\n",
            ]);
            expect(cannotWriteImmediately.handed.map((record) => record.message)).toEqual(["handed on later"]);
        });

        test("is written to stderr when the only transport is a null one, which keeps nothing", async () => {
            const lines = await stderrLinesWrittenWhile([new NullTransport()], (logger) => {
                entryPoint.logFatal(logger, "discarded by the null transport");
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain("discarded by the null transport");
        });

        test("is written to stderr when the logger has no transport at all", async () => {
            const lines = await stderrLinesWrittenWhile([], (logger) => {
                entryPoint.logFatal(logger, "nowhere to go");
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain("nowhere to go");
        });

        test("is not written to stderr when a transport wrote it, alone or beside transports that failed or could not", async () => {
            const alone = new CapturingTransport();
            const besideOthers = new CapturingTransport();

            const linesAlone = await stderrLinesWrittenWhile([alone], (logger) => {
                entryPoint.logFatal(logger, "kept by its transport");
            });
            const linesBesideOthers = await stderrLinesWrittenWhile(
                [new RejectingTransport(), new CannotWriteImmediatelyTransport(), besideOthers],
                (logger) => {
                    entryPoint.logFatal(logger, "kept by the third transport");
                }
            );

            expect(alone.records().map((record) => record.message)).toEqual(["kept by its transport"]);
            expect(besideOthers.records().map((record) => record.message)).toEqual(["kept by the third transport"]);
            expect(linesAlone).toEqual([]);
            expect(linesBesideOthers).toEqual([]);
        });

        test("is written nowhere when the application silenced its logs, since its own setting dropped the record", async () => {
            const transport = new CapturingTransport();
            const lines = await stderrLinesWrittenWhile(
                [transport],
                (logger) => {
                    entryPoint.logFatal(logger, "silenced by the level");
                },
                LogLevel.SILENT
            );

            expect(transport.records()).toEqual([]);
            expect(lines).toEqual([]);
        });

        test("the line hides the secrets the masking rules name, in the message and in the error it carried", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                entryPoint.logFatal(
                    logger,
                    "Login failed: password=hunter2",
                    { error: new Error("connect postgres://app:s3cret@db.internal/app") }
                );
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).not.toContain("hunter2");
            expect(lines[0]).not.toContain("s3cret");
            expect(lines[0]).toContain("password=[hidden]");
            expect(lines[0]).toContain("postgres://app:[hidden]@db.internal/app");
        });

        test("the line is escaped as a log line is, so a line break in the message cannot add a line of its own", async () => {
            const lines = await stderrLinesWrittenWhile([new RejectingTransport()], (logger) => {
                entryPoint.logFatal(logger, "first line\nFORGED second line");
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain("first line\\nFORGED second line");
            expect((lines[0] as string).match(/\n/g)).toHaveLength(1);
        });

        test("with exit: true, the line is on stderr before the process exits, and a transport that could not write immediately is never handed the record", () => {
            // The exit happens inside fatal(), so nothing after it runs:
            // the queue never hands the record on, and stderr is the only
            // place it can be.
            const whatHappened: string[] = [];
            const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
            const { logger } = buildLogger({ transports: [cannotWriteImmediately] });
            const originalProcessExit = process.exit;
            const stderrWrite = spyOn(process.stderr, "write").mockImplementation((text) => {
                whatHappened.push(`stderr: ${String(text)}`);

                return true;
            });

            process.exit = function(code?: number | string | null): never {
                whatHappened.push(`exit: ${String(code)}`);
                throw new Error("process.exit was called");
            } as typeof process.exit;

            try
            {
                expect(() => entryPoint.logFatal(logger, "lost unless it is on stderr", undefined, { exit: true, exitCode: 3 }))
                    .toThrow("process.exit was called");
            }
            finally
            {
                process.exit = originalProcessExit;
                stderrWrite.mockRestore();
            }

            expect(whatHappened).toEqual([
                `stderr: [Voltis][Logging] No transport wrote this FATAL record on channel '${entryPoint.channelName}' ` +
                "immediately, so it is written here: lost unless it is on stderr\n",
                "exit: 3",
            ]);
            expect(cannotWriteImmediately.handed).toEqual([]);
        });
    });

    describe("queue resize", () => {
        test("setQueueMaxSize updates the internal queue cap without losing pending records", async () => {
            // A frequent path: bootstrap creates a default-cap queue and
            // Phase 2 resizes from `config('logging.queue.maxSize')`. The
            // already-enqueued boot records must survive the resize.
            const transport = new CapturingTransport();
            const logger = new Logger({
                minimumLevel: LogLevel.DEBUG,
                defaultChannel: "Test",
                transports: [transport],
                processors: [],
                queueMaxSize: 5,
            });

            logger.info("phase-1");
            logger.setQueueMaxSize(50);

            await logger.flush();

            expect(transport.records().map((r) => r.message)).toEqual(["phase-1"]);
        });

        test("setQueueMaxSize ignores zero or negative caps — matches constructor fallback so enqueue never sees maxSize 0", async () => {
            // queue.maxSize: 0 in config would pass 0 into resize(); LogQueue then
            // treats `length >= 0` as always true and drops on every enqueue.
            const { logger, transport } = buildLogger({ queueMaxSize: 100 });
            const logQueue = (logger as unknown as { logQueue: { droppedCount(): number } }).logQueue;

            logger.setQueueMaxSize(0);

            for (let index = 0; index < 25; index++)
            {
                logger.info(`burst-a-${index}`);
            }

            expect(logQueue.droppedCount()).toBe(0);

            logger.setQueueMaxSize(-10);

            for (let index = 0; index < 25; index++)
            {
                logger.info(`burst-b-${index}`);
            }

            await logger.flush();

            expect(logQueue.droppedCount()).toBe(0);
            expect(transport.records()).toHaveLength(50);
        });
    });

    describe("close", () => {
        test("flushes the queue and closes every transport in turn", async () => {
            const closeOrder: string[] = [];

            class TrackingTransport implements TransportContract
            {
                public readonly minimumLevel: LogLevel = LogLevel.DEBUG;
                public readonly bubble: boolean = true;
                public flushCalls: number = 0;
                public closeCalls: number = 0;

                public constructor(private readonly tag: string) {}

                public handle(): Promise<void> { return Promise.resolve(); }
                public writeImmediately(): ImmediateWriteOutcome { return ImmediateWriteOutcome.Written; }
                public flush(): Promise<void> { this.flushCalls++; closeOrder.push(`flush-${this.tag}`); return Promise.resolve(); }
                public close(): Promise<void> { this.closeCalls++; closeOrder.push(`close-${this.tag}`); return Promise.resolve(); }
            }

            const first = new TrackingTransport("first");
            const second = new TrackingTransport("second");

            const logger = new Logger({
                minimumLevel: LogLevel.DEBUG,
                defaultChannel: "Test",
                transports: [first, second],
                processors: [],
                queueMaxSize: 100,
            });

            await logger.close();

            expect(first.flushCalls).toBe(1);
            expect(first.closeCalls).toBe(1);
            expect(second.flushCalls).toBe(1);
            expect(second.closeCalls).toBe(1);

            // Flush precedes close on both — close drains then releases handles.
            const firstFlushIndex = closeOrder.indexOf("flush-first");
            const firstCloseIndex = closeOrder.indexOf("close-first");
            expect(firstFlushIndex).toBeLessThan(firstCloseIndex);
        });
    });

    describe("describeFileTransportPaths", () => {
        // The paths reported here are what `server:status` and the
        // detached-start checklist print as "your logs are here". The
        // transports below are constructed against synthetic absolute paths
        // and never written to, so no file handles are ever opened and no
        // cleanup is needed — both file transports open lazily on first write.
        function buildFileTransport(absolutePath: string): FileTransport
        {
            return new FileTransport({
                absolutePath: absolutePath,
                formatter: new JsonFormatter(),
            });
        }

        function buildRotatingFileTransport(absolutePath: string): RotatingFileTransport
        {
            return new RotatingFileTransport({
                absolutePath: absolutePath,
                formatter: new JsonFormatter(),
                rotationStrategy: new DailyRotationStrategy(),
            });
        }

        function buildLoggerWithTransports(transports: readonly TransportContract[]): Logger
        {
            return new Logger({
                minimumLevel: LogLevel.DEBUG,
                defaultChannel: "Test",
                transports: transports,
                processors: [],
                queueMaxSize: 100,
            });
        }

        test("returns exactly the file and rotating-file paths, in transport declaration order, skipping console and null transports", () => {
            const logger = buildLoggerWithTransports([
                buildFileTransport("/synthetic/logs/first.log"),
                new ConsoleTransport({ formatter: new JsonFormatter() }),
                buildRotatingFileTransport("/synthetic/logs/second.log"),
                new NullTransport(),
                buildFileTransport("/synthetic/logs/third.log"),
            ]);

            expect(logger.describeFileTransportPaths()).toEqual([
                "/synthetic/logs/first.log",
                "/synthetic/logs/second.log",
                "/synthetic/logs/third.log",
            ]);
        });

        test("returns an empty array when only console and null transports are configured", () => {
            const consoleOnly = buildLoggerWithTransports([
                new ConsoleTransport({ formatter: new JsonFormatter() }),
            ]);
            expect(consoleOnly.describeFileTransportPaths()).toEqual([]);

            const nullOnly = buildLoggerWithTransports([new NullTransport()]);
            expect(nullOnly.describeFileTransportPaths()).toEqual([]);
        });

        test("returns an empty array when no transports are configured at all", () => {
            const logger = buildLoggerWithTransports([]);

            expect(logger.describeFileTransportPaths()).toEqual([]);
        });

        test("selection is instanceof-keyed, not duck-typed — a custom transport exposing a path property is skipped", () => {
            // Only FileTransport and RotatingFileTransport instances name real
            // log files. A userland transport that happens to carry a `path`
            // property must not leak into the "your logs are here" list.
            class PathBearingTransport extends CapturingTransport
            {
                public readonly path: string = "/synthetic/logs/impostor.log";
            }

            const logger = buildLoggerWithTransports([
                new PathBearingTransport(),
                buildFileTransport("/synthetic/logs/genuine.log"),
            ]);

            expect(logger.describeFileTransportPaths()).toEqual([
                "/synthetic/logs/genuine.log",
            ]);
        });

        test("reflects the current transport list after setTransports replaces it", () => {
            // The logger is reconfigured in place at boot (Phase 1 defaults →
            // Phase 2 config), so the report must always read the live list.
            const logger = buildLoggerWithTransports([
                buildFileTransport("/synthetic/logs/phase-one.log"),
            ]);

            expect(logger.describeFileTransportPaths()).toEqual(["/synthetic/logs/phase-one.log"]);

            logger.setTransports([
                buildRotatingFileTransport("/synthetic/logs/phase-two.log"),
            ]);

            expect(logger.describeFileTransportPaths()).toEqual(["/synthetic/logs/phase-two.log"]);
        });

        test("paths are reported verbatim - no Unicode normalisation of emoji or combining marks", () => {
            // "e\u0301" (e + combining acute) and its NFC form "\u00E9" are
            // different strings that render identically. The path must survive
            // untouched: if anything in the reporting chain normalised it, the
            // reported value would become the NFC variant and the assertions
            // below would fail. Escape sequences keep the decomposed form
            // pinned in source regardless of editor or tooling normalisation.
            const decomposedPath = "/synthetic/logs/re\u0301sume\u0301 \u{1F642}.log";
            const nfcVariant = decomposedPath.normalize("NFC");

            // Fixture sanity: the two forms must genuinely differ, otherwise
            // the verbatim assertions below would be vacuous.
            expect(decomposedPath).not.toBe(nfcVariant);

            const logger = buildLoggerWithTransports([
                buildFileTransport(decomposedPath),
            ]);

            const reportedPaths = logger.describeFileTransportPaths();
            expect(reportedPaths).toEqual([decomposedPath]);
            expect(reportedPaths[0]).not.toBe(nfcVariant);
        });
    });

    describe("runWithRequestId", () => {
        test("tags log records with the request id when a RequestIdProcessor is set", async () => {
            const processor = new RequestIdProcessor();
            const { logger, transport } = buildLogger({ processors: [processor] });

            logger.setRequestIdProcessor(processor);

            await logger.runWithRequestId("req-abc-123", async () => {
                logger.info("inside the request frame");
            });

            await logger.flush();

            const record = transport.records()[0];
            expect(record?.extra.requestId).toBe("req-abc-123");
        });

        test("executes the callback and returns its value even when no processor is set", async () => {
            const { logger } = buildLogger();

            // No setRequestIdProcessor call — processor is null.
            const result = logger.runWithRequestId("req-xyz", () => "callback-return-value");

            expect(result).toBe("callback-return-value");
        });

        test("records emitted outside the frame do not carry the request id", async () => {
            const processor = new RequestIdProcessor();
            const { logger, transport } = buildLogger({ processors: [processor] });

            logger.setRequestIdProcessor(processor);

            await logger.runWithRequestId("req-scoped", async () => {
                logger.info("inside frame");
            });

            logger.info("outside frame");

            await logger.flush();

            const [inside, outside] = transport.records();
            expect(inside?.extra.requestId).toBe("req-scoped");
            expect(outside?.extra.requestId).toBeUndefined();
        });

        test("nested runWithRequestId calls are isolated — inner id does not leak to outer", async () => {
            const processor = new RequestIdProcessor();
            const { logger, transport } = buildLogger({ processors: [processor] });

            logger.setRequestIdProcessor(processor);

            await logger.runWithRequestId("outer-id", async () => {
                await logger.runWithRequestId("inner-id", async () => {
                    logger.info("inside inner frame");
                });

                logger.info("back in outer frame");
            });

            await logger.flush();

            const [inner, outer] = transport.records();
            expect(inner?.extra.requestId).toBe("inner-id");
            expect(outer?.extra.requestId).toBe("outer-id");
        });
    });

});
