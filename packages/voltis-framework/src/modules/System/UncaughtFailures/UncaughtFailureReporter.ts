import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { ChannelLogger } from "@voltis/modules/Logging/ChannelLogger";
import { SynchronousDispatchOutcome } from "@voltis/modules/Logging/Enums/SynchronousDispatchOutcome";
import { LastResortErrorWriter } from "@voltis/modules/Logging/LastResortErrorWriter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { Logger } from "@voltis/modules/Logging/Logger";
import { UncaughtFailureOrigin } from "@voltis/modules/System/Enums/UncaughtFailureOrigin";

/**
 * Writes the log record of a failure that escaped every handler.
 *
 * Every record goes through the logger's synchronous path. A fatal
 * failure's record is therefore written before the shutdown it starts, and
 * a record written while the logger is closing, or after it has closed,
 * is appended to a log file through a descriptor of its own, and opens no
 * stream that nothing would close.
 *
 * A failure is never left unreported: when no transport wrote the record,
 * because the level gate dropped it, every transport failed, or the logger
 * itself threw, one line goes to stderr, which is where the runtime would
 * have printed the failure had the framework not been listening.
 */
export class UncaughtFailureReporter
{
    public static readonly displayName: string = "UncaughtFailureReporter";

    public constructor(private readonly logger: Logger) {}

    /** Reports a failure that ends the process. */
    public reportFatalFailure(origin: UncaughtFailureOrigin, failure: unknown): void
    {
        const message = origin === UncaughtFailureOrigin.UncaughtException
            ? "An exception was thrown and nothing caught it, so the process is no longer in a known state. " +
                "It shuts down and exits with code 1."
            : "A promise was rejected and nothing handled it, and 'app.unhandledRejections' is 'exit'. " +
                "The process shuts down and exits with code 1.";

        this.writeAtOnce(this.logger.channel("Application"), LogLevel.FATAL, message, failure, {
            origin: origin,
            error: failure,
        });
    }

    /** Reports an unhandled rejection the process continues after. */
    public reportUnhandledRejection(failure: unknown): void
    {
        this.writeAtOnce(
            this.logger.channel("Application"),
            LogLevel.ERROR,
            "A promise was rejected and nothing handled it. The work it stood for did not finish, and the code " +
            "that started it was not told. The process continues, since 'app.unhandledRejections' is 'log'. " +
            "Await the promise, or catch its rejection where the work is started.",
            failure,
            { origin: UncaughtFailureOrigin.UnhandledRejection, error: failure }
        );
    }

    /**
     * Reports a failure the framework had already contained when it
     * handed it to the runtime (an `IsolatedFailure`), which the process
     * continues after.
     */
    public reportIsolatedFailure(failure: unknown): void
    {
        this.writeAtOnce(
            this.logger.channel("Container"),
            LogLevel.ERROR,
            `${ThrownValueDescriber.messageOf(failure)} The failure was contained, and the process continues.`,
            // The wrapper's own text only repeats the message above: what
            // it wraps is what failed.
            ThrownValueDescriber.causeOf(failure) ?? failure,
            { error: failure }
        );
    }

    /**
     * Writes the record through `channel` now. `whatFailed` is the thrown
     * value the stderr line names when no transport wrote the record.
     */
    private writeAtOnce(
        channel: ChannelLogger,
        level: LogLevel,
        message: string,
        whatFailed: unknown,
        context: Readonly<Record<string, unknown>>
    ): void
    {
        let outcome: SynchronousDispatchOutcome;

        try
        {
            outcome = channel.dispatchSynchronously(level, message, context);
        }
        catch (loggerFailure)
        {
            UncaughtFailureReporter.writeToStderr(message, whatFailed);
            LastResortErrorWriter.write("The logger failed while that failure was being logged", loggerFailure);

            return;
        }

        if (outcome !== SynchronousDispatchOutcome.Written)
        {
            UncaughtFailureReporter.writeToStderr(message, whatFailed);
        }
    }

    private static writeToStderr(message: string, whatFailed: unknown): void
    {
        LastResortErrorWriter.writeLine(`${message} What failed: ${ThrownValueDescriber.textOf(whatFailed)}`);
    }
}
