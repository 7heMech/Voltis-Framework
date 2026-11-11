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
 * last reports at `error`.
 */
export class DefaultJobExceptionHandler
{
    public static readonly displayName: string = "DefaultJobExceptionHandler";

    public report(error: unknown, context: JobContext): ExceptionReport
    {
        const message = ThrownValueDescriber.messageOf(error);
        const reportContext: Record<string, unknown> = { error: message };

        const stack = ThrownValueDescriber.stackOf(error);

        if (stack !== undefined)
        {
            reportContext.stack = stack;
        }

        return context.attempt < context.maxAttempts
            ? ExceptionReport.warn(message, reportContext)
            : ExceptionReport.error(message, reportContext);
    }

    public render(_error: unknown, context: JobContext): JobOutcome
    {
        return context.attempt < context.maxAttempts ? JobOutcome.retry() : JobOutcome.fail();
    }
}
