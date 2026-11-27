// Composed over `queue-live-app` as `modules/MailProbe/Application/Mail/PlainProbeMail.ts`.
import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * A mail class that declares no `displayName`, as an application's own
 * mail classes need not. In a build whose class names are mangled, the
 * module names it by the name its source gives it, so its events say
 * `PlainProbeMail`. Its subject and body name its note.
 */
export class PlainProbeMail extends MailMessage<{ readonly note: string }>
{
    public override subject(): string
    {
        return `plain probe ${this.props.note}`;
    }

    public override text(): string
    {
        return `body of ${this.props.note}`;
    }
}
