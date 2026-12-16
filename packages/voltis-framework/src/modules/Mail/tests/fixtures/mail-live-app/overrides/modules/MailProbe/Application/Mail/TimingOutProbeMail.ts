// Composed over `queue-live-app` as `modules/MailProbe/Application/Mail/TimingOutProbeMail.ts`.
import { Duration } from "#voltis/modules/DateTime/Duration";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/**
 * A mail whose queued attempt may run for two seconds, so a mail server
 * that never answers makes the attempt end at its timeout.
 */
export class TimingOutProbeMail extends MailMessage<{ readonly note: string }>
{
    public static override readonly displayName: string = "TimingOutProbeMail";

    public static override readonly timeout: Duration = Duration.ofSeconds(2);

    public override subject(): string
    {
        return `timing out probe ${this.props.note}`;
    }

    public override text(): string
    {
        return `body of ${this.props.note}`;
    }
}
