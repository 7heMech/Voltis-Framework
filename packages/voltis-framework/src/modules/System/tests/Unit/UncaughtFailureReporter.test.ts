import { describe, expect, spyOn, test } from "bun:test";

import { IsolatedFailure } from "@voltis/modules/Container/Errors/IsolatedFailure";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { UncaughtFailureOrigin } from "@voltis/modules/System/Enums/UncaughtFailureOrigin";
import { UncaughtFailureReporter } from "@voltis/modules/System/UncaughtFailures/UncaughtFailureReporter";
import { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How the record of a failure no kernel caught reaches the log, and the
 * rule that it is never lost. A fatal failure's record is written at once,
 * before the shutdown it starts can close the logger. A failure the
 * process continues after is an ordinary error record, queued in order
 * with the records around it, so a transport that cannot write at once
 * receives it too. Whenever no transport is known to have taken a record,
 * it is written to stderr as one escaped line, its secrets hidden under the
 * logger's masking rules, which is where the runtime would have printed
 * the failure had the framework not been listening.
 *
 * Each case builds its own logger with the transports it needs, and reads
 * stderr through a stub that writes nothing.
 */

/** The message of every fatal record an uncaught exception produces. */
const UNCAUGHT_EXCEPTION_MESSAGE =
    "An exception was thrown and nothing caught it, so the process is no longer in a known state. It shuts down " +
    "and exits with code 1.";

/** The message of every error record a logged unhandled rejection produces. */
const UNHANDLED_REJECTION_MESSAGE =
    "A promise was rejected and nothing handled it. The work it stood for did not finish, and the code that " +
    "started it was not told. The process continues, since 'app.unhandledRejections' is 'log'. Await the promise, " +
    "or catch its rejection where the work is started.";

/**
 * A transport that keeps what `handleSync()` is handed to send later, as
 * one that reports to an error tracking service over a network must, and
 * says so through `writesSynchronously`.
 */
class SendsLaterTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel;
    public readonly bubble: boolean = true;
    public readonly writesSynchronously: boolean = false;
    public readonly handledSynchronously: WrittenLogRecord[] = [];
    public readonly handledFromQueue: WrittenLogRecord[] = [];

    public constructor(minimumLevel: LogLevel = LogLevel.DEBUG)
    {
        this.minimumLevel = minimumLevel;
    }

    public handle(record: WrittenLogRecord): Promise<void>
    {
        this.handledFromQueue.push(record);

        return Promise.resolve();
    }

    public handleSync(record: WrittenLogRecord): void
    {
        this.handledSynchronously.push(record);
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

/** A logger whose every write throws, as one whose record writer is broken does. */
class ThrowingLogger extends Logger
{
    public static readonly FAILURE_MESSAGE: string = "the record writer is broken";

    public override dispatchFromChannel(): void
    {
        throw new Error(ThrowingLogger.FAILURE_MESSAGE);
    }

    public override dispatchFromChannelSync(): never
    {
        throw new Error(ThrowingLogger.FAILURE_MESSAGE);
    }
}

/** A logger over `transports`, its global minimum `minimumLevel`. */
function loggerWith(transports: readonly TransportContract[], minimumLevel: LogLevel = LogLevel.DEBUG): Logger
{
    return new Logger({ minimumLevel: minimumLevel, defaultChannel: "App", transports: transports, processors: [], queueMaxSize: 100 });
}

/** A reporter over `logger`, before a shutdown has begun unless `hasShutdownBegun` says otherwise. */
function reporterOver(logger: Logger, hasShutdownBegun: boolean = false): UncaughtFailureReporter
{
    return new UncaughtFailureReporter(logger, () => hasShutdownBegun);
}

/** Runs `action`, and hands back each line written to stderr meanwhile, writing none of them. */
async function stderrWrittenWhile(action: () => Promise<void> | void): Promise<readonly string[]>
{
    const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);

    try
    {
        await action();

        return stderrWrite.mock.calls.map((writeArguments) => String(writeArguments[0]));
    }
    finally
    {
        stderrWrite.mockRestore();
    }
}

describe("UncaughtFailureReporter", () =>
{
    describe("a fatal failure", () =>
    {
        test("an uncaught exception's record is written at once, before any flush, on the Application channel at fatal level, naming its origin and the error", async () =>
        {
            const capturing = new CapturingTransport();
            const thrown = new Error("thrown in a timer");
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([capturing])).reportFatalFailure(UncaughtFailureOrigin.UncaughtException, thrown);
            });

            expect(capturing.records()).toHaveLength(1);

            const [record] = capturing.records();

            expect(record?.channel).toBe("Application");
            expect(record?.level).toBe(LogLevel.FATAL);
            expect(record?.message).toBe(UNCAUGHT_EXCEPTION_MESSAGE);
            expect(record?.context).toEqual({ origin: "uncaught-exception", error: thrown });
            expect(lines).toEqual([]);
        });

        test("an unhandled rejection under 'exit' is written with its own message and origin", () =>
        {
            const capturing = new CapturingTransport();

            reporterOver(loggerWith([capturing])).reportFatalFailure(UncaughtFailureOrigin.UnhandledRejection, new Error("rejected"));

            expect(capturing.records()[0]?.message).toBe(
                "A promise was rejected and nothing handled it, and 'app.unhandledRejections' is 'exit'. The process " +
                "shuts down and exits with code 1."
            );
            expect(capturing.records()[0]?.context["origin"]).toBe("unhandled-rejection");
        });

        test("with only a transport that cannot write at once, that transport is handed the record and the stderr line is written too", async () =>
        {
            const sendsLater = new SendsLaterTransport();
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([sendsLater])).reportFatalFailure(UncaughtFailureOrigin.UncaughtException, new Error("thrown in a timer"));
            });

            expect(sendsLater.handledSynchronously.map((record) => record.levelName)).toEqual(["FATAL"]);
            expect(lines).toEqual([`${UNCAUGHT_EXCEPTION_MESSAGE} What failed: Error: thrown in a timer\n`]);
        });

        test("beside a transport that writes at once, a transport that cannot does not stop the record counting as written", async () =>
        {
            const capturing = new CapturingTransport();
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([new SendsLaterTransport(), capturing])).reportFatalFailure(UncaughtFailureOrigin.UncaughtException, new Error("x"));
            });

            expect(capturing.records()).toHaveLength(1);
            expect(lines).toEqual([]);
        });

        test.each([
            ["the logger's level drops every record", (): Logger => loggerWith([new CapturingTransport()], LogLevel.SILENT)],
            ["the only transport is a null one", (): Logger => loggerWith([new NullTransport()])],
            ["there is no transport at all", (): Logger => loggerWith([])],
        ])("when %s, the stderr line is written", async (_description, buildLogger: () => Logger) =>
        {
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(buildLogger()).reportFatalFailure(UncaughtFailureOrigin.UncaughtException, new Error("thrown in a timer"));
            });

            expect(lines).toEqual([`${UNCAUGHT_EXCEPTION_MESSAGE} What failed: Error: thrown in a timer\n`]);
        });

        test("when the logger throws, the stderr line is written, then one naming the logger's own failure", async () =>
        {
            const throwing = new ThrowingLogger({ minimumLevel: LogLevel.DEBUG, defaultChannel: "App", transports: [], processors: [], queueMaxSize: 10 });
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(throwing).reportFatalFailure(UncaughtFailureOrigin.UncaughtException, new Error("thrown in a timer"));
            });

            expect(lines).toEqual([
                `${UNCAUGHT_EXCEPTION_MESSAGE} What failed: Error: thrown in a timer\n`,
                `The logger failed while that failure was being logged: Error: ${ThrowingLogger.FAILURE_MESSAGE}\n`,
            ]);
        });
    });

    describe("an unhandled rejection the process continues after, before a shutdown", () =>
    {
        test("is queued as an ordinary error record, in order with the records logged around it", async () =>
        {
            const capturing = new CapturingTransport();
            const logger = loggerWith([capturing]);
            const reason = new Error("rejected with nothing awaiting it");

            logger.channel("Billing").info("before the rejection");
            reporterOver(logger).reportUnhandledRejection(reason);
            logger.channel("Billing").info("after the rejection");

            // Queued, so nothing is written until the queue drains.
            expect(capturing.records()).toEqual([]);

            await logger.flush();

            expect(capturing.records().map((record) => record.message)).toEqual([
                "before the rejection",
                UNHANDLED_REJECTION_MESSAGE,
                "after the rejection",
            ]);
            expect(capturing.records()[1]?.channel).toBe("Application");
            expect(capturing.records()[1]?.level).toBe(LogLevel.ERROR);
            expect(capturing.records()[1]?.context).toEqual({ origin: "unhandled-rejection", error: reason });
        });

        test("reaches a transport that cannot write at once through handle(), and no stderr line is written", async () =>
        {
            const sendsLater = new SendsLaterTransport();
            const logger = loggerWith([sendsLater]);
            const lines = await stderrWrittenWhile(async () =>
            {
                reporterOver(logger).reportUnhandledRejection(new Error("rejected"));
                await logger.flush();
            });

            expect(sendsLater.handledFromQueue.map((record) => record.message)).toEqual([UNHANDLED_REJECTION_MESSAGE]);
            expect(sendsLater.handledSynchronously).toEqual([]);
            expect(lines).toEqual([]);
        });

        test.each([
            ["the logger's level drops error records", (): Logger => loggerWith([new CapturingTransport()], LogLevel.FATAL)],
            ["the only transport is a null one", (): Logger => loggerWith([new NullTransport()])],
            ["the only transport takes fatal records alone", (): Logger => loggerWith([new SendsLaterTransport(LogLevel.FATAL)])],
        ])("when %s, it is written to stderr instead, and nothing is queued", async (_description, buildLogger: () => Logger) =>
        {
            const logger = buildLogger();
            const lines = await stderrWrittenWhile(async () =>
            {
                reporterOver(logger).reportUnhandledRejection(new Error("rejected"));
                await logger.flush();
            });

            expect(lines).toEqual([`${UNHANDLED_REJECTION_MESSAGE} What failed: Error: rejected\n`]);
        });

        test("when the logger throws, the stderr line is written, then one naming the logger's own failure", async () =>
        {
            const throwing = new ThrowingLogger({ minimumLevel: LogLevel.DEBUG, defaultChannel: "App", transports: [new CapturingTransport()], processors: [], queueMaxSize: 10 });
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(throwing).reportUnhandledRejection(new Error("rejected"));
            });

            expect(lines).toEqual([
                `${UNHANDLED_REJECTION_MESSAGE} What failed: Error: rejected\n`,
                `The logger failed while that failure was being logged: Error: ${ThrowingLogger.FAILURE_MESSAGE}\n`,
            ]);
        });
    });

    describe("an unhandled rejection the process continues after, once a shutdown has begun", () =>
    {
        test("is written at once, since the queue may never be drained again", () =>
        {
            const capturing = new CapturingTransport();

            reporterOver(loggerWith([capturing]), true).reportUnhandledRejection(new Error("rejected during the drain"));

            expect(capturing.records().map((record) => record.message)).toEqual([UNHANDLED_REJECTION_MESSAGE]);
        });

        test("with only a transport that cannot write at once, the stderr line is written too", async () =>
        {
            const sendsLater = new SendsLaterTransport();
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([sendsLater]), true).reportUnhandledRejection(new Error("rejected during the drain"));
            });

            expect(sendsLater.handledSynchronously).toHaveLength(1);
            expect(lines).toEqual([`${UNHANDLED_REJECTION_MESSAGE} What failed: Error: rejected during the drain\n`]);
        });
    });

    describe("a failure the framework had already contained", () =>
    {
        test("is queued on the Container channel at error level, its message saying the process continues", async () =>
        {
            const capturing = new CapturingTransport();
            const logger = loggerWith([capturing]);
            const isolated = new IsolatedFailure("A listener threw while a request scope was being disposed.", {
                cause: new Error("the listener's own failure"),
            });

            reporterOver(logger).reportIsolatedFailure(isolated);
            await logger.flush();

            expect(capturing.records()).toHaveLength(1);
            expect(capturing.records()[0]?.channel).toBe("Container");
            expect(capturing.records()[0]?.level).toBe(LogLevel.ERROR);
            expect(capturing.records()[0]?.message).toBe(
                "A listener threw while a request scope was being disposed. The failure was contained, and the process continues."
            );
            expect(capturing.records()[0]?.context).toEqual({ error: isolated });
        });

        test("when it reaches stderr, the line names the failure the wrapper contained, not the wrapper", async () =>
        {
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([])).reportIsolatedFailure(
                    new IsolatedFailure("A listener threw.", { cause: new TypeError("listener read a missing field") })
                );
            });

            expect(lines).toEqual([
                "A listener threw. The failure was contained, and the process continues. What failed: TypeError: listener read a missing field\n",
            ]);
        });
    });

    describe("the stderr line", () =>
    {
        test("hides the secrets the logger's masking rules name, as a log record would", async () =>
        {
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([])).reportFatalFailure(
                    UncaughtFailureOrigin.UncaughtException,
                    new Error("connect ECONNREFUSED postgres://app:hunter2@db.internal:5432/app")
                );
            });

            expect(lines).toHaveLength(1);
            expect(lines[0]).not.toContain("hunter2");
            expect(lines[0]).toContain("postgres://app:[hidden]@db.internal:5432/app");
        });

        test("leaves the failure's text out when masking it fails, rather than write it unmasked", async () =>
        {
            const logger = loggerWith([]);

            spyOn(logger, "maskSecretsIn").mockImplementation(() =>
            {
                throw new Error("a masking rule is broken");
            });

            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(logger).reportFatalFailure(UncaughtFailureOrigin.UncaughtException, new Error("password=hunter2"));
            });

            expect(lines).toEqual([
                `${UNCAUGHT_EXCEPTION_MESSAGE} What failed is not written: masking its secrets failed (a masking rule is broken).\n`,
            ]);
        });

        test("is one line: a line break or a terminal control in the failure's message is escaped, never written as it is", async () =>
        {
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([])).reportFatalFailure(
                    UncaughtFailureOrigin.UncaughtException,
                    new Error("first line\nFORGED second line\u001b[2J")
                );
            });

            expect(lines).toHaveLength(1);
            expect((lines[0] as string).match(/\n/g)).toHaveLength(1);
            expect(lines[0]).not.toContain("\u001b");
            expect(lines[0]).toContain("first line\\nFORGED second line");
        });

        test.each([
            ["undefined", undefined, "undefined"],
            ["null", null, "null"],
            ["a string", "a thrown string", "a thrown string"],
            ["a plain object", { code: "E_NOT_AN_ERROR" }, "[object Object]"],
        ])("names a thrown value that is not an Error (%s) by its text", async (_description, thrown: unknown, expectedText: string) =>
        {
            const lines = await stderrWrittenWhile(() =>
            {
                reporterOver(loggerWith([])).reportFatalFailure(UncaughtFailureOrigin.UncaughtException, thrown);
            });

            expect(lines).toEqual([`${UNCAUGHT_EXCEPTION_MESSAGE} What failed: ${expectedText}\n`]);
        });
    });
});
