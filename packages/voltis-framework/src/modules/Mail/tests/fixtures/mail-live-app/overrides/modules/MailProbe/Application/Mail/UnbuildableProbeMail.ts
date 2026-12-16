// Composed over `queue-live-app` as `modules/MailProbe/Application/Mail/UnbuildableProbeMail.ts`.
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/** A mail that cannot be built: its subject is empty, which the module refuses before anything is sent. */
export class UnbuildableProbeMail extends MailMessage<{ readonly note: string }>
{
    public static override readonly displayName: string = "UnbuildableProbeMail";

    public override subject(): string
    {
        return "   ";
    }

    public override text(): string
    {
        return `body of ${this.props.note}`;
    }
}
