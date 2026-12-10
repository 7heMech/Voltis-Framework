import { describe, expect, spyOn, test } from "bun:test";

import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { SynchronousDispatchOutcome } from "@voltis/modules/Logging/Enums/SynchronousDispatchOutcome";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The logger's answers to a caller whose record must not be lost: what
 * happened to a record sent through the synchronous path, whether a record
 * logged now would reach a transport that keeps it, and the masking rules
 * applied to text written outside a record. The framework's reports of
 * uncaught failures read these answers to decide when to write a failure
 * to stderr as well, so a wrong answer either loses a failure or writes a
 * needless line.
 *
 * A record counts as written only by a transport that says its
 * synchronous write has finished when `handleSync()` returns: one that
 * buffers, sends later or discards never counts, wherever it stands in the
 * list of transports.
 */

/** A transport whose synchronous path keeps the record to send later, and says so. */
class SendsLaterTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel;
    public readonly bubble: boolean;
    public readonly writesSynchronously: boolean = false;
    public readonly handedSynchronously: WrittenLogRecord[] = [];

    public constructor(options: { readonly minimumLevel?: LogLevel; readonly bubble?: boolean } = {})
    {
        this.minimumLevel = options.minimumLevel ?? LogLevel.DEBUG;
        this.bubble = options.bubble ?? true;
    }

    public handle(): Promise<void>
    {
        return Promise.resolve();
    }

    public handleSync(record: WrittenLogRecord): void
    {
        this.handedSynchronously.push(record);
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

/** A transport that says it writes at once, and whose every write fails. */
class FailingTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.DEBUG;
    public readonly bubble: boolean = true;
    public readonly writesSynchronously: boolean = true;

    public handle(): Promise<void>
    {
        return Promise.reject(new Error("the disk is full"));
    }

    public handleSync(): void
    {
        throw new Error("the disk is full");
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

/** A capturing transport that takes only records of `minimumLevel` and above. */
class CapturingFromLevel extends CapturingTransport
{
    public override readonly minimumLevel: LogLevel;

    public constructor(minimumLevel: LogLevel)
    {
        super();
        this.minimumLevel = minimumLevel;
    }
}

/** A logger over `transports`, its global minimum `minimumLevel`. */
function loggerWith(transports: readonly TransportContract[], minimumLevel: LogLevel = LogLevel.DEBUG): Logger
{
    return new Logger({ minimumLevel: minimumLevel, defaultChannel: "App", transports: transports, processors: [], queueMaxSize: 100 });
}

/** Sends one fatal record through the synchronous path, silencing the diagnostic a failing transport prints. */
function dispatchFatal(logger: Logger, channelName: string = "Billing"): SynchronousDispatchOutcome
{
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);

    try
    {
        return logger.dispatchFromChannelSync(channelName, LogLevel.FATAL, "a record that must not be lost");
    }
    finally
    {
        consoleError.mockRestore();
    }
}

describe("Logger's synchronous dispatch", () =>
{
    describe("says the record was written", () =>
    {
        test("when a transport that writes at once took it", () =>
        {
            const capturing = new CapturingTransport();

            expect(dispatchFatal(loggerWith([capturing]))).toBe(SynchronousDispatchOutcome.Written);
            expect(capturing.records()).toHaveLength(1);
        });

        test("when one transport that writes at once took it among others that failed or write later", () =>
        {
            const capturing = new CapturingTransport();

            expect(dispatchFatal(loggerWith([new SendsLaterTransport(), new FailingTransport(), capturing, new NullTransport()])))
                .toBe(SynchronousDispatchOutcome.Written);
        });

        test("through a channel's own handle, which forwards the channel's name", () =>
        {
            const capturing = new CapturingTransport();
            const outcome = loggerWith([capturing]).channel("Billing").dispatchSynchronously(LogLevel.ERROR, "through the channel");

            expect(outcome).toBe(SynchronousDispatchOutcome.Written);
            expect(capturing.records()[0]?.channel).toBe("Billing");
            expect(capturing.records()[0]?.level).toBe(LogLevel.ERROR);
        });
    });

    describe("says the record was not written", () =>
    {
        test("when the only transport writes later, though that transport was handed the record", () =>
        {
            const sendsLater = new SendsLaterTransport();

            expect(dispatchFatal(loggerWith([sendsLater]))).toBe(SynchronousDispatchOutcome.NotWritten);
            expect(sendsLater.handedSynchronously).toHaveLength(1);
        });

        test("when a transport that writes later stands beside a null transport", () =>
        {
            expect(dispatchFatal(loggerWith([new SendsLaterTransport(), new NullTransport()]))).toBe(SynchronousDispatchOutcome.NotWritten);
        });

        test("when a transport that writes later stands beside one that failed", () =>
        {
            expect(dispatchFatal(loggerWith([new SendsLaterTransport(), new FailingTransport()]))).toBe(SynchronousDispatchOutcome.NotWritten);
        });

        test("when the only transport that writes at once failed", () =>
        {
            expect(dispatchFatal(loggerWith([new FailingTransport()]))).toBe(SynchronousDispatchOutcome.NotWritten);
        });

        test("when the only transport is a null one", () =>
        {
            expect(dispatchFatal(loggerWith([new NullTransport()]))).toBe(SynchronousDispatchOutcome.NotWritten);
        });

        test("when there is no transport at all", () =>
        {
            expect(dispatchFatal(loggerWith([]))).toBe(SynchronousDispatchOutcome.NotWritten);
        });

        test("when the transport that writes at once takes a higher level than the record's", () =>
        {
            const capturing = new CapturingFromLevel(LogLevel.FATAL);
            const outcome = loggerWith([capturing]).dispatchFromChannelSync("Billing", LogLevel.ERROR, "below that transport's level");

            expect(outcome).toBe(SynchronousDispatchOutcome.NotWritten);
            expect(capturing.records()).toEqual([]);
        });

        test("when a transport that writes later stops the fan-out before the one that would have written it", () =>
        {
            const capturing = new CapturingTransport();

            expect(dispatchFatal(loggerWith([new SendsLaterTransport({ bubble: false }), capturing]))).toBe(SynchronousDispatchOutcome.NotWritten);
            expect(capturing.records()).toEqual([]);
        });
    });

    describe("says the level gate dropped the record", () =>
    {
        test("when the logger's minimum is above the record's level, and no transport is handed it", () =>
        {
            const capturing = new CapturingTransport();
            const outcome = loggerWith([capturing], LogLevel.FATAL).dispatchFromChannelSync("Billing", LogLevel.ERROR, "dropped");

            expect(outcome).toBe(SynchronousDispatchOutcome.BelowMinimumLevel);
            expect(capturing.records()).toEqual([]);
        });

        test("when the logger is silenced, even for a fatal record", () =>
        {
            expect(dispatchFatal(loggerWith([new CapturingTransport()], LogLevel.SILENT))).toBe(SynchronousDispatchOutcome.BelowMinimumLevel);
        });
    });
});

describe("Logger.wouldReachTransport()", () =>
{
    test("is true when the gate lets the level through and a transport that keeps records takes it", () =>
    {
        expect(loggerWith([new CapturingTransport()]).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(true);
    });

    test("counts a transport that writes later: it keeps a queued record, which reaches it through handle()", () =>
    {
        expect(loggerWith([new SendsLaterTransport()]).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(true);
    });

    test("is false when the logger's minimum is above the level", () =>
    {
        expect(loggerWith([new CapturingTransport()], LogLevel.FATAL).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(false);
    });

    test("follows a channel's own level, which takes the place of the logger's minimum for that channel", () =>
    {
        const logger = loggerWith([new CapturingTransport()]);

        logger.setChannelLevels(new Map([["Billing", LogLevel.FATAL]]));

        expect(logger.wouldReachTransport("Billing", LogLevel.ERROR)).toBe(false);
        expect(logger.wouldReachTransport("Shipping", LogLevel.ERROR)).toBe(true);
    });

    test("follows the framework level for a framework channel, which a userland channel never answers to", () =>
    {
        const logger = loggerWith([new CapturingTransport()]);

        logger.setFrameworkLevel(LogLevel.FATAL);

        expect(logger.wouldReachTransport("Application", LogLevel.ERROR)).toBe(false);
        expect(logger.wouldReachTransport("Billing", LogLevel.ERROR)).toBe(true);
    });

    test("is false when the only transport is a null one, or there is none", () =>
    {
        expect(loggerWith([new NullTransport()]).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(false);
        expect(loggerWith([]).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(false);
    });

    test("is false when every transport takes only a higher level, and true once one takes this level", () =>
    {
        expect(loggerWith([new CapturingFromLevel(LogLevel.FATAL)]).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(false);
        expect(loggerWith([new CapturingFromLevel(LogLevel.FATAL), new NullTransport(), new CapturingFromLevel(LogLevel.ERROR)])
            .wouldReachTransport("Billing", LogLevel.ERROR)).toBe(true);
    });
});

describe("Logger.maskSecretsIn()", () =>
{
    test("hides a secret written inside text under the logger's masking rules, as a record's message is", () =>
    {
        expect(loggerWith([]).maskSecretsIn("connect ECONNREFUSED postgres://app:hunter2@db.internal:5432/app"))
            .toBe("connect ECONNREFUSED postgres://app:[hidden]@db.internal:5432/app");
    });

    test("leaves the text as it is when masking is turned off", () =>
    {
        const logger = loggerWith([]);

        logger.setRecordWriter(LogRecordWriter.withoutMasking());

        expect(logger.maskSecretsIn("postgres://app:hunter2@db.internal/app")).toBe("postgres://app:hunter2@db.internal/app");
    });
});
