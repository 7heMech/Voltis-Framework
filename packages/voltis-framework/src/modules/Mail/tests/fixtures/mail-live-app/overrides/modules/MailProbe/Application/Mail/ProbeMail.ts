// Composed over `queue-live-app` as `modules/MailProbe/Application/Mail/ProbeMail.ts`.
import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/** A mail sent with the module's defaults: one attempt when it is queued. Its subject and body name its note. */
export class ProbeMail extends MailMessage<{ readonly note: string }>
{
    public static override readonly displayName: string = "ProbeMail";

    public override subject(): string
    {
        return `probe ${this.props.note}`;
    }

    public override text(): string
    {
        return `body of ${this.props.note}`;
    }
}
