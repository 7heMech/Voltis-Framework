// Composed over `queue-live-app` as `modules/MailProbe/Application/Listeners/RecordMailOutcomes.ts`.
import { appendFileSync } from "node:fs";

import { Subscriber } from "#voltis/modules/Application/Subscriber";
import { config } from "#voltis/modules/Config/Helpers/config";
import type { SubscriptionRegistrar } from "#voltis/modules/Events/SubscriptionRegistrar";
import { MailFailedEvent } from "#voltis/modules/Mail/Events/MailFailedEvent";
import { MailSentEvent } from "#voltis/modules/Mail/Events/MailSentEvent";

/**
 * Appends one JSON line for each mail event to the file the composed
 * app's `config/mailprobe.ts` names, with the process that dispatched it,
 * so a test reads every outcome whichever process sent the mail.
 */
export class RecordMailOutcomes extends Subscriber
{
    public static override readonly displayName: string = "RecordMailOutcomes";

    public static subscribe(events: SubscriptionRegistrar<RecordMailOutcomes>): void
    {
        events.on(MailSentEvent, (recorder, event) =>
        {
            recorder.append({
                event: "sent",
                messageId: event.messageId,
                mailer: event.mailer,
                mailClass: event.mailClass,
                subject: event.subject,
                to: event.recipients.to.map((recipient) => recipient.address),
            });
        });
        events.on(MailFailedEvent, (recorder, event) =>
        {
            recorder.append({
                event: "failed",
                messageId: event.messageId,
                mailer: event.mailer,
                mailClass: event.mailClass,
                subject: event.subject,
                reason: event.reason,
                errorMessage: event.errorMessage,
                to: event.recipients.to.map((recipient) => recipient.address),
            });
        });
    }

    public append(outcome: Readonly<Record<string, unknown>>): void
    {
        appendFileSync(config.getOrFail<string>("mailprobe.outcomesFile"), `${JSON.stringify({ pid: process.pid, ...outcome })}\n`, "utf-8");
    }
}
