import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { DefaultJobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/DefaultJobExceptionHandler";
import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import { MailFailureReason } from "@voltis/modules/Mail/Enums/MailFailureReason";
import { MailOutcomeReporter } from "@voltis/modules/Mail/Internal/MailOutcomeReporter";

/**
 * Decides what happens to a queued mail whose attempt failed, before the
 * application's own job handlers and the framework's default do.
 *
 * A mail the mail server judged and refused is failed at once, whatever
 * attempts it has left: the server would refuse the same mail again, and
 * an address that does not exist stays that way. Every other failure is
 * left to the next layer, which retries while the mail has attempts.
 *
 * A failed attempt is logged once, by this handler. A refused mail is
 * logged as an error that says it will not be retried. Every other
 * failure is logged in the framework default's own words, which say
 * whether the attempt will be retried.
 */
export class QueuedMailExceptionHandler extends JobExceptionHandler
{
    public static override readonly displayName: string = "QueuedMailExceptionHandler";

    private static readonly DEFAULT_HANDLER: DefaultJobExceptionHandler = new DefaultJobExceptionHandler();

    public override report(error: unknown, context: JobContext): ExceptionReport
    {
        if (MailOutcomeReporter.reasonOf(error) !== MailFailureReason.Rejected)
        {
            return QueuedMailExceptionHandler.DEFAULT_HANDLER.report(error, context);
        }

        const message = ThrownValueDescriber.messageOf(error);
        const reportContext: Record<string, unknown> = { error: message };
        const stack = ThrownValueDescriber.stackOf(error);

        if (stack !== undefined)
        {
            reportContext.stack = stack;
        }

        return ExceptionReport.error(
            `Job '${context.jobName}' failed on attempt ${context.attempt} of ${context.maxAttempts}, and will not be ` +
            `retried, because the mail server refused the mail: ${message}`,
            reportContext
        );
    }

    public override async render(error: unknown): Promise<JobOutcome | null>
    {
        return MailOutcomeReporter.reasonOf(error) === MailFailureReason.Rejected ? JobOutcome.fail() : null;
    }
}
