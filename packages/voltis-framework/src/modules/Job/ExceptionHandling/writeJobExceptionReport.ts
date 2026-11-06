import type { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * Emit the log entry described by an `ExceptionReport` for the job
 * channel, the sibling of the console's `writeConsoleExceptionReport`.
 * Every entry names the job and its attempt, never its payload.
 */
export function writeJobExceptionReport(report: ExceptionReport, context: JobContext): void
{
    if (report.isSuppressed)
    {
        return;
    }

    const logContext = {
        job: context.jobName,
        jobId: context.jobId,
        attempt: context.attempt,
        maxAttempts: context.maxAttempts,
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
