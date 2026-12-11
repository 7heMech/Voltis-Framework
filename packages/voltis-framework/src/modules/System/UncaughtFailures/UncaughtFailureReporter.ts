import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { ChannelLogger } from "#voltis/modules/Logging/ChannelLogger";
import { SynchronousDispatchOutcome } from "#voltis/modules/Logging/Enums/SynchronousDispatchOutcome";
import { LastResortErrorWriter } from "#voltis/modules/Logging/LastResortErrorWriter";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { Logger } from "#voltis/modules/Logging/Logger";
import { UncaughtFailureOrigin } from "#voltis/modules/System/Enums/UncaughtFailureOrigin";

/**
 * Writes the log record of a failure that escaped every handler, and
 * never leaves one unreported: a record no transport is known to have
 * taken goes to stderr as one line, which is where the runtime would have
 * printed the failure had the framework not been listening. The line is
 * masked under the logger's rules, so it never shows a secret the record
 * would have hidden.
 *
 * A fatal failure's record is written immediately, so it is written
 * before the shutdown it starts. It counts as written only when a
 * transport answered that it wrote it. A transport that cannot write
 * immediately, or that discards, does not count, so with only such
 * transports the stderr line is written too, and the logger hands the
 * record to those transports from its queue.
 *
 * A failure the process continues after is an ordinary error record: it
 * goes through the logger's queue, in order with the records around it,
 * to every transport, one that cannot write immediately included. It is
 * written to stderr instead when the level gate would drop it, or no
 * transport would take it.
 *
 * Once a shutdown has begun, every record is written immediately: the
 * queue may never be drained again, and a record appended through a
 * descriptor of its own opens no log stream that nothing would close.
 */
export class UncaughtFailureReporter
{
    public static readonly displayName: string = "UncaughtFailureReporter";

    public constructor(
        private readonly logger: Logger,
        private readonly hasShutdownBegun: () => boolean
    ) {}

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
        this.writeErrorOfContinuingProcess(
            this.logger.channel("Application"),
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
        this.writeErrorOfContinuingProcess(
            this.logger.channel("Container"),
            `${ThrownValueDescriber.messageOf(failure)} The failure was contained, and the process continues.`,
            // The wrapper's own text only repeats the message above: what
            // it wraps is what failed.
            ThrownValueDescriber.causeOf(failure) ?? failure,
            { error: failure }
        );
    }

    /**
     * Logs an error the process continues after: through the queue, as
     * any error record is, unless a shutdown has begun or nothing would
     * take the record. `whatFailed` is the thrown value the stderr line
     * names.
     */
    private writeErrorOfContinuingProcess(
        channel: ChannelLogger,
        message: string,
        whatFailed: unknown,
        context: Readonly<Record<string, unknown>>
    ): void
    {
        if (this.hasShutdownBegun())
        {
            this.writeAtOnce(channel, LogLevel.ERROR, message, whatFailed, context);

            return;
        }

        try
        {
            if (channel.wouldReachTransport(LogLevel.ERROR) === false)
            {
                this.writeToStderr(message, whatFailed);

                return;
            }

            channel.error(message, context);
        }
        catch (loggerFailure)
        {
            this.reportLoggerFailure(message, whatFailed, loggerFailure);
        }
    }

    /**
     * Writes the record through `channel` now. `whatFailed` is the thrown
     * value the stderr line names when no transport answered that it
     * wrote the record.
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
            this.reportLoggerFailure(message, whatFailed, loggerFailure);

            return;
        }

        if (outcome !== SynchronousDispatchOutcome.Written)
        {
            this.writeToStderr(message, whatFailed);
        }
    }

    private reportLoggerFailure(message: string, whatFailed: unknown, loggerFailure: unknown): void
    {
        this.writeToStderr(message, whatFailed);
        LastResortErrorWriter.write("The logger failed while that failure was being logged", loggerFailure);
    }

    /**
     * Writes the failure as one line on stderr, its secrets hidden under the
     * logger's masking rules. If masking fails, the failure's text is left
     * out rather than written unmasked.
     */
    private writeToStderr(message: string, whatFailed: unknown): void
    {
        const line = `${message} What failed: ${ThrownValueDescriber.textOf(whatFailed)}`;
        let maskedLine: string;

        try
        {
            maskedLine = this.logger.maskSecretsIn(line);
        }
        catch (maskingFailure)
        {
            maskedLine = `${message} What failed is not written: masking its secrets failed ` +
                `(${ThrownValueDescriber.messageOf(maskingFailure)}).`;
        }

        LastResortErrorWriter.writeLine(maskedLine);
    }
}
