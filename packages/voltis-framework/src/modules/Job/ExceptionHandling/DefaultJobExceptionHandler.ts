import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";

/**
 * The framework's job-channel safety floor: it always runs last and
 * always decides, so no failure leaves an attempt undecided. Userland
 * handlers are purely additive on top.
 *
 * It retries while attempts remain and fails the job on the last one. A
 * retried attempt reports at `warn`, because the job may yet succeed; the
 * last reports at `error`. Each message names the job, the attempt, what
 * happens next and the error's own message, and the entry's context holds
 * the thrown value itself, so the log writes its stack, its own fields and
 * its cause chain.
 */
export class DefaultJobExceptionHandler
{
    public static readonly displayName: string = "DefaultJobExceptionHandler";

    public report(error: unknown, context: JobContext): ExceptionReport
    {
        const message = ThrownValueDescriber.messageOf(error);
        // The thrown value itself, so the log writes all of it: its stack,
        // its own fields, its cause chain (`Logging/Formatters/LogValueNormaliser`).
        const reportContext: Record<string, unknown> = { error: error };

        const job = `Job '${context.jobName}'`;
        const attempts = `${context.attempt} of ${context.maxAttempts}`;
        const errorText = message === "" ? ". Its error has no message." : `: ${message}`;

        return context.attempt < context.maxAttempts
            ? ExceptionReport.warn(`${job} failed on attempt ${attempts}, so it will be retried${errorText}`, reportContext)
            : ExceptionReport.error(
                `${job} failed on its last attempt, ${attempts}, so it will not be retried${errorText}`,
                reportContext
            );
    }

    public render(_error: unknown, context: JobContext): JobOutcome
    {
        return context.attempt < context.maxAttempts ? JobOutcome.retry() : JobOutcome.fail();
    }
}
