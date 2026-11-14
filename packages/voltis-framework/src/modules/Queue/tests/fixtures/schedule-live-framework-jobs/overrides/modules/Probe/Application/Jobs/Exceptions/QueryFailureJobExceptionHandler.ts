// Composed over `queue-live-app` as `modules/Probe/Application/Jobs/Exceptions/QueryFailureJobExceptionHandler.ts`.
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobContext } from "@voltis/modules/Job/JobContext";

/**
 * The application's own handler for a job whose statement the database
 * refused, mapped in `bootstrap/JobKernel.ts`. It reports the failure in
 * words of its own, naming the job, its queue and its connection, so a
 * case reading a worker's log lines can tell that this handler, and not
 * the framework's default, reported it. It decides nothing: the default
 * then retries the job until its attempts are used, and fails it.
 */
export class QueryFailureJobExceptionHandler extends JobExceptionHandler
{
    public static readonly REPORT_MESSAGE: string = "The application's job kernel handler reported a job whose statement the database refused.";

    public override report(error: unknown, context: JobContext): ExceptionReport
    {
        return ExceptionReport.error(QueryFailureJobExceptionHandler.REPORT_MESSAGE, {
            jobQueue: context.queue,
            jobConnection: context.connection,
            refusal: error instanceof Error ? error.message : String(error),
        });
    }
}
