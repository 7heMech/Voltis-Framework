import type { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { JobAttemptLogContext } from "@voltis/modules/Job/Types/JobAttemptLogContext";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * Emit the log entry described by an `ExceptionReport` for the job
 * channel, the sibling of the console's `writeConsoleExceptionReport`.
 * Every entry names the job, its attempt, its queue and connection and
 * the worker running it, as `attemptLogContext` holds them, never its
 * payload.
 */
export function writeJobExceptionReport(report: ExceptionReport, attemptLogContext: JobAttemptLogContext): void
{
    if (report.isSuppressed)
    {
        return;
    }

    const logContext = {
        ...attemptLogContext,
        ...report.context,
    };
    const channel = log().channel("Queue");

    if (report.level === "error")
    {
        channel.error(report.message, logContext);
    }
    else if (report.level === "warn")
    {
        channel.warn(report.message, logContext);
    }
    else
    {
        channel.info(report.message, logContext);
    }
}
