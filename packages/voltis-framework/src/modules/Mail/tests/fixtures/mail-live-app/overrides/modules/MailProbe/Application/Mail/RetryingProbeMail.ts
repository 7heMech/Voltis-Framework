// Composed over `queue-live-app` as `modules/MailProbe/Application/Mail/RetryingProbeMail.ts`.
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/** A mail that is tried three times when it is queued, 100 ms apart. */
export class RetryingProbeMail extends MailMessage<{ readonly note: string }>
{
    public static override readonly displayName: string = "RetryingProbeMail";

    public static override readonly maxAttempts: number = 3;

    public static override readonly backoff: Backoff = Backoff.fixed(Duration.ofMilliseconds(100));

    public override subject(): string
    {
        return `retrying probe ${this.props.note}`;
    }

    public override text(): string
    {
        return `body of ${this.props.note}`;
    }
}
