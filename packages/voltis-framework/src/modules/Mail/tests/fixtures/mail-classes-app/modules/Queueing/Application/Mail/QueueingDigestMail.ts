import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

export type QueueingDigestMailProps = {
    readonly week: number;
};

/**
 * A mail class that declares every option a queued mail can: three
 * attempts ten seconds apart, a queue and a connection of its own, a
 * delay, and a time limit for each attempt.
 */
export class QueueingDigestMail extends MailMessage<QueueingDigestMailProps>
{
    public static override readonly displayName: string = "QueueingDigestMail";

    public static override readonly queue: string = "digests";

    public static override readonly connection: string = "reports";

    public static override readonly maxAttempts: number = 3;

    public static override readonly backoff: Backoff = Backoff.fixed(Duration.ofSeconds(10));

    public static override readonly delay: Duration = Duration.ofMinutes(5);

    public static override readonly timeout: Duration = Duration.ofSeconds(20);

    public override subject(): string
    {
        return `Your digest for week ${this.props.week}`;
    }

    public override text(): string
    {
        return `Week ${this.props.week} in review.`;
    }
}
