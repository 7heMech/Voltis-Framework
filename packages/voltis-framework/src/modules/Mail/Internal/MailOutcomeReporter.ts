import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { MailTextRules } from "@voltis/modules/Mail/Composition/MailTextRules";
import { MailFailureReason } from "@voltis/modules/Mail/Enums/MailFailureReason";
import { MailHistoryStatus } from "@voltis/modules/Mail/Enums/MailHistoryStatus";
import { MailFailedEvent } from "@voltis/modules/Mail/Events/MailFailedEvent";
import { MailSentEvent } from "@voltis/modules/Mail/Events/MailSentEvent";
import type { MailHistory } from "@voltis/modules/Mail/History/MailHistory";
import type { MailOutcome } from "@voltis/modules/Mail/Types/MailOutcome";

/**
 * Reports what became of a mail, once that is known: the one place a
 * sent mail and a failed one are told to the rest of the application.
 * It writes the mail history's row first, when the history is on, then
 * dispatches the event, so a listener that reads the history finds the
 * row. Nothing here can fail the mail it reports: a row that cannot be
 * written is logged, and a framework event's dispatch never throws.
 */
export class MailOutcomeReporter
{
    public static readonly displayName: string = "MailOutcomeReporter";

    /** The code of the job runtime's failure for an attempt that passed its timeout. */
    private static readonly TIMED_OUT_CODE: string = "job-timed-out";

    /** How much of a failure's message an event carries. */
    private static readonly MAXIMUM_ERROR_MESSAGE_LENGTH: number = 500;

    /**
     * The losses of a worker after which a mail may have been sent. The
     * fourth, `run-once-reclaims-used`, is a job that never started.
     */
    private static readonly WORKER_LOSSES_AFTER_A_START: ReadonlySet<string> = new Set<string>([
        "attempts-used",
        "lease-lost",
        "run-once-started",
    ]);

    public constructor(
        private readonly frameworkEvents: FrameworkEventDispatcher,
        private readonly history: MailHistory
    ) {}

    public async reportSent(outcome: MailOutcome & { readonly subject: string }): Promise<void>
    {
        await this.history.record({ ...outcome, status: MailHistoryStatus.Sent, error: null });

        await this.frameworkEvents.dispatch(new MailSentEvent(
            outcome.messageId,
            outcome.mailerName,
            outcome.mailClassName,
            outcome.recipients,
            outcome.subject
        ));
    }

    public async reportFailed(outcome: MailOutcome, failure: unknown): Promise<void>
    {
        const reason = MailOutcomeReporter.reasonOf(failure);
        const errorMessage = MailTextRules.excerptForMessage(
            MailOutcomeReporter.messageOf(failure),
            MailOutcomeReporter.MAXIMUM_ERROR_MESSAGE_LENGTH
        );

        await this.history.record({
            ...outcome,
            // A mail whose worker was lost, or whose attempt passed its
            // timeout, while it was being sent may have arrived, so it is
            // not recorded as failed.
            status: reason === MailFailureReason.OutcomeUnknown
                ? MailHistoryStatus.OutcomeUnknown
                : MailHistoryStatus.Failed,
            error: errorMessage,
        });

        await this.frameworkEvents.dispatch(new MailFailedEvent(
            outcome.messageId,
            outcome.mailerName,
            outcome.mailClassName,
            outcome.recipients,
            outcome.subject,
            reason,
            errorMessage
        ));
    }

    /**
     * Why a mail failed, read off the failure's own `code`, which the
     * module's errors and the job runtime's each carry. Read by its code
     * and never by its class, so a failure is recognised whichever copy
     * of the framework made it.
     */
    public static reasonOf(failure: unknown): MailFailureReason
    {
        const code = MailOutcomeReporter.textFieldOf(failure, "code");

        if (code === "mail-rejected")
        {
            return MailFailureReason.Rejected;
        }
        else if (code === "mail-transport")
        {
            return MailFailureReason.Transport;
        }
        else if (code === MailOutcomeReporter.TIMED_OUT_CODE)
        {
            return MailFailureReason.OutcomeUnknown;
        }
        else if (code === "job-worker-lost")
        {
            const lossReason = MailOutcomeReporter.textFieldOf(failure, "reason");

            return lossReason !== null && MailOutcomeReporter.WORKER_LOSSES_AFTER_A_START.has(lossReason)
                ? MailFailureReason.OutcomeUnknown
                : MailFailureReason.Error;
        }

        return MailFailureReason.Error;
    }

    /**
     * The message a failure is reported with: its own, except for an
     * attempt that passed its timeout. The job runtime's message for that
     * says only that the job ran out of time, so the module says what that
     * means for the mail: whether it was sent is not known.
     */
    private static messageOf(failure: unknown): string
    {
        if (MailOutcomeReporter.textFieldOf(failure, "code") !== MailOutcomeReporter.TIMED_OUT_CODE)
        {
            return ThrownValueDescriber.messageOf(failure);
        }

        const timeoutMs: unknown = typeof failure === "object" && failure !== null
            ? Reflect.get(failure, "timeoutMs")
            : undefined;
        const timeout = typeof timeoutMs === "number" && Number.isSafeInteger(timeoutMs) && timeoutMs > 0
            ? `its timeout of ${timeoutMs}ms`
            : "its timeout";

        return `Whether the mail was sent is not known: the attempt sending it passed ${timeout} before it ` +
            "finished, and the mail server may already have taken the mail.";
    }

    private static textFieldOf(candidate: unknown, fieldName: string): string | null
    {
        if (typeof candidate !== "object" || candidate === null)
        {
            return null;
        }

        const field: unknown = Reflect.get(candidate, fieldName);

        return typeof field === "string" ? field : null;
    }
}
