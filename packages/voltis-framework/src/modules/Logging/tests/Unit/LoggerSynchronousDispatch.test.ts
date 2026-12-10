import { describe, expect, spyOn, test } from "bun:test";

import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { SynchronousDispatchOutcome } from "@voltis/modules/Logging/Enums/SynchronousDispatchOutcome";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import {
    CannotWriteImmediatelyTransport,
    CapturingTransport,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The logger's answers to a caller whose record must not be lost: what
 * happened to a record it wrote immediately, whether a record logged now
 * would reach a transport that keeps it, and the masking rules applied to
 * text written outside a record. The framework's reports of uncaught
 * failures read these answers to decide when to write a failure to stderr
 * as well, so a wrong answer either loses a failure or writes a needless
 * line.
 *
 * A record counts as written only when a transport answered `Written` to
 * `writeImmediately()`. A transport that answered `NotWritten` never
 * counts, wherever it stands in the list of transports, and is handed the
 * record through `handle()` from the queue: once, in order, and never
 * beside a second copy for a transport that had already written it.
 */

/** A transport whose every write fails, immediate or not, and which counts the records `handle()` was given. */
class FailingTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.DEBUG;
    public readonly bubble: boolean = true;
    public handleCallCount: number = 0;

    public handle(): Promise<void>
    {
        this.handleCallCount += 1;

        return Promise.reject(new Error("the disk is full"));
    }

    public writeImmediately(): ImmediateWriteOutcome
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

/** Writes one fatal record immediately, silencing the diagnostic a failing transport prints. */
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

/**
 * Runs `logRecords` with stderr silenced. `fatal()` writes a record no
 * transport wrote immediately to stderr, which a case about where the
 * record is handed afterwards keeps out of the test run's output.
 */
function withStderrSilenced(logRecords: () => void): void
{
    const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);

    try
    {
        logRecords();
    }
    finally
    {
        stderrWrite.mockRestore();
    }
}

/**
 * Drains the logger's queue, and hands back what was written to stderr
 * while it drained: the diagnostic for a transport that failed, and the
 * line for a record no transport took.
 */
async function drainQueueCollectingStderr(logger: Logger): Promise<string>
{
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);
    const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);

    try
    {
        await logger.flush();

        return stderrWrite.mock.calls.map((call) => String(call[0])).join("");
    }
    finally
    {
        consoleError.mockRestore();
        stderrWrite.mockRestore();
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

        test("when one transport that writes at once took it among others that failed or could not", () =>
        {
            const capturing = new CapturingTransport();

            expect(dispatchFatal(loggerWith([new CannotWriteImmediatelyTransport(), new FailingTransport(), capturing, new NullTransport()])))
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
        test("when the only transport cannot write immediately, though that transport was asked", () =>
        {
            const cannotWriteImmediately = new CannotWriteImmediatelyTransport();

            expect(dispatchFatal(loggerWith([cannotWriteImmediately]))).toBe(SynchronousDispatchOutcome.NotWritten);
            expect(cannotWriteImmediately.askedToWriteImmediately).toHaveLength(1);
        });

        test("when a transport that cannot write immediately stands beside a null transport", () =>
        {
            expect(dispatchFatal(loggerWith([new CannotWriteImmediatelyTransport(), new NullTransport()])))
                .toBe(SynchronousDispatchOutcome.NotWritten);
        });

        test("when a transport that cannot write immediately stands beside one that failed", () =>
        {
            expect(dispatchFatal(loggerWith([new CannotWriteImmediatelyTransport(), new FailingTransport()])))
                .toBe(SynchronousDispatchOutcome.NotWritten);
        });

        test("when a transport answers with nothing, as one written without the types could", () =>
        {
            // Only an answer of Written counts. Counting anything else
            // would let a transport that returns nothing mark a record
            // written that it never wrote.
            const answersNothing = new CannotWriteImmediatelyTransport();

            answersNothing.writeImmediately = function(): ImmediateWriteOutcome
            {
                return undefined as unknown as ImmediateWriteOutcome;
            };

            expect(dispatchFatal(loggerWith([answersNothing]))).toBe(SynchronousDispatchOutcome.NotWritten);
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

        test("and leaves reporting it to the caller: the dispatch itself writes nothing to stderr", () =>
        {
            // The framework's reports of uncaught failures write their own
            // stderr line when they get this answer. A line from the
            // dispatch too would report each of those failures twice.
            const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);

            try
            {
                expect(dispatchFatal(loggerWith([new FailingTransport()]))).toBe(SynchronousDispatchOutcome.NotWritten);
                expect(dispatchFatal(loggerWith([new CannotWriteImmediatelyTransport()]))).toBe(SynchronousDispatchOutcome.NotWritten);
                expect(stderrWrite).not.toHaveBeenCalled();
            }
            finally
            {
                stderrWrite.mockRestore();
            }
        });

        test("when a transport that cannot write immediately stops the fan-out before the one that would have written it", () =>
        {
            const capturing = new CapturingTransport();

            expect(dispatchFatal(loggerWith([new CannotWriteImmediatelyTransport({ bubble: false }), capturing])))
                .toBe(SynchronousDispatchOutcome.NotWritten);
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

describe("a record a transport could not write immediately", () =>
{
    test("is handed to that transport through handle(), once, when the queue drains", async () =>
    {
        const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
        const logger = loggerWith([cannotWriteImmediately]);

        dispatchFatal(logger);

        // Asked at once, and handed nothing until the queue runs.
        expect(cannotWriteImmediately.askedToWriteImmediately).toHaveLength(1);
        expect(cannotWriteImmediately.handed).toEqual([]);

        await logger.flush();

        expect(cannotWriteImmediately.handed).toHaveLength(1);
        expect(cannotWriteImmediately.handed[0]?.message).toBe("a record that must not be lost");
        expect(cannotWriteImmediately.handed[0]?.level).toBe(LogLevel.FATAL);
        expect(cannotWriteImmediately.handed[0]?.channel).toBe("Billing");
    });

    test("is not handed a second time to a transport that had already written it", async () =>
    {
        // The file a fatal record was appended to must not get the line
        // twice because a network transport beside it needed the queue.
        const capturing = new CapturingTransport();
        const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
        const logger = loggerWith([capturing, cannotWriteImmediately]);

        dispatchFatal(logger);
        await logger.flush();

        expect(capturing.records()).toHaveLength(1);
        expect(cannotWriteImmediately.handed).toHaveLength(1);
    });

    test("reaches handle() behind the records that were already waiting in the queue", async () =>
    {
        const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
        const logger = loggerWith([cannotWriteImmediately]);

        withStderrSilenced(() =>
        {
            logger.channel("Billing").info("logged first");
            logger.channel("Billing").fatal("logged second, and written immediately");
            logger.channel("Billing").info("logged third");
        });
        await logger.flush();

        expect(cannotWriteImmediately.handed.map((record) => record.message)).toEqual([
            "logged first",
            "logged second, and written immediately",
            "logged third",
        ]);
    });

    test("is handed on from Logger.fatal() and from a channel's fatal() alike", async () =>
    {
        const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
        const logger = loggerWith([cannotWriteImmediately]);

        withStderrSilenced(() =>
        {
            logger.fatal("from the logger");
            logger.channel("Billing").fatal("from a channel");
        });
        await logger.flush();

        expect(cannotWriteImmediately.handed.map((record) => `${record.channel}: ${record.message}`)).toEqual([
            "App: from the logger",
            "Billing: from a channel",
        ]);
    });

    test("is handed with its secrets hidden, as every record a transport receives is", async () =>
    {
        const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
        const logger = loggerWith([cannotWriteImmediately]);

        withStderrSilenced(() =>
        {
            logger.channel("Billing").fatal("could not connect", { password: "hunter2" });
        });
        await logger.flush();

        expect(JSON.stringify(cannotWriteImmediately.handed[0]?.context)).not.toContain("hunter2");
    });

    test("is not handed to a transport whose immediate write failed: a failure is reported, never tried again", async () =>
    {
        const failing = new FailingTransport();
        const logger = loggerWith([failing]);

        dispatchFatal(logger);
        await drainQueueCollectingStderr(logger);

        expect(failing.handleCallCount).toBe(0);
    });

    test("is not handed to a transport the logger no longer has when the queue drains", async () =>
    {
        // The logger's transports are replaced when the logging config is
        // applied, and a transport that was replaced has been let go.
        const replaced = new CannotWriteImmediatelyTransport();
        const replacement = new CannotWriteImmediatelyTransport();
        const logger = loggerWith([replaced]);

        dispatchFatal(logger);
        logger.setTransports([replacement]);
        await logger.flush();

        expect(replaced.handed).toEqual([]);
        expect(replacement.handed).toEqual([]);
    });

    test("is never handed to a transport that stands behind one that stops the fan-out", async () =>
    {
        const stopsTheFanOut = new CannotWriteImmediatelyTransport({ bubble: false });
        const standsBehind = new CannotWriteImmediatelyTransport();
        const logger = loggerWith([stopsTheFanOut, standsBehind]);

        dispatchFatal(logger);
        await logger.flush();

        expect(stopsTheFanOut.handed).toHaveLength(1);
        expect(standsBehind.askedToWriteImmediately).toEqual([]);
        expect(standsBehind.handed).toEqual([]);
    });

    test("is neither asked of nor handed to a transport that takes only a higher level", async () =>
    {
        const takesFatalOnly = new CannotWriteImmediatelyTransport({ minimumLevel: LogLevel.FATAL });
        const logger = loggerWith([takesFatalOnly]);

        logger.dispatchFromChannelSync("Billing", LogLevel.ERROR, "below that transport's level");
        await logger.flush();

        expect(takesFatalOnly.askedToWriteImmediately).toEqual([]);
        expect(takesFatalOnly.handed).toEqual([]);
    });

    test("is handed to a transport that answered with nothing, which has not written it", async () =>
    {
        const answersNothing = new CannotWriteImmediatelyTransport();

        answersNothing.writeImmediately = function(): ImmediateWriteOutcome
        {
            return undefined as unknown as ImmediateWriteOutcome;
        };

        const logger = loggerWith([answersNothing]);

        dispatchFatal(logger);
        await logger.flush();

        expect(answersNothing.handed).toHaveLength(1);
    });

    describe("when the transport's handle() then fails", () =>
    {
        const LOST_RECORD_LINE = "No transport wrote this FATAL record";

        test("the record is written to stderr when no transport had written it immediately", async () =>
        {
            const failsLater = new CannotWriteImmediatelyTransport({ handleFailure: new Error("the tracker is unreachable") });
            const logger = loggerWith([failsLater]);

            dispatchFatal(logger);

            const stderr = await drainQueueCollectingStderr(logger);

            expect(stderr).toContain(LOST_RECORD_LINE);
            expect(stderr).toContain("a record that must not be lost");
        });

        test("nothing says the record was lost when another transport had written it immediately", async () =>
        {
            // The line would be false: the record is in the other
            // transport's output, and only one copy of it failed.
            const capturing = new CapturingTransport();
            const failsLater = new CannotWriteImmediatelyTransport({ handleFailure: new Error("the tracker is unreachable") });
            const logger = loggerWith([capturing, failsLater]);

            dispatchFatal(logger);

            const stderr = await drainQueueCollectingStderr(logger);

            expect(capturing.records()).toHaveLength(1);
            expect(stderr).not.toContain(LOST_RECORD_LINE);
        });

        test("nothing is written to stderr when handle() takes the record", async () =>
        {
            const cannotWriteImmediately = new CannotWriteImmediatelyTransport();
            const logger = loggerWith([cannotWriteImmediately]);

            dispatchFatal(logger);

            expect(await drainQueueCollectingStderr(logger)).toBe("");
        });

        test.each([
            {
                entryPoint: "Logger.fatal()",
                logFatal: function(logger: Logger): void
                {
                    logger.fatal("already on stderr");
                },
            },
            {
                entryPoint: "a channel's fatal()",
                logFatal: function(logger: Logger): void
                {
                    logger.channel("Billing").fatal("already on stderr");
                },
            },
        ])("a record $entryPoint already wrote to stderr is not written there a second time", async ({ logFatal }) =>
        {
            // fatal() wrote the record to stderr when no transport wrote
            // it immediately. The transport's later failure is still
            // reported, but the record itself is on stderr once.
            const failsLater = new CannotWriteImmediatelyTransport({ handleFailure: new Error("the tracker is unreachable") });
            const logger = loggerWith([failsLater]);
            const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);
            let writtenByFatal: string;

            try
            {
                logFatal(logger);
                writtenByFatal = stderrWrite.mock.calls.map((call) => String(call[0])).join("");
            }
            finally
            {
                stderrWrite.mockRestore();
            }

            const writtenWhileDraining = await drainQueueCollectingStderr(logger);

            expect(writtenByFatal.match(/already on stderr/g)).toHaveLength(1);
            expect(writtenWhileDraining).not.toContain("already on stderr");
            expect(writtenWhileDraining).not.toContain(LOST_RECORD_LINE);
        });
    });
});

describe("Logger.wouldReachTransport()", () =>
{
    test("is true when the gate lets the level through and a transport that keeps records takes it", () =>
    {
        expect(loggerWith([new CapturingTransport()]).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(true);
    });

    test("counts a transport that cannot write immediately: it keeps a queued record, which reaches it through handle()", () =>
    {
        expect(loggerWith([new CannotWriteImmediatelyTransport()]).wouldReachTransport("Billing", LogLevel.ERROR)).toBe(true);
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
