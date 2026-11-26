import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/** A mail class whose declared attempts are outside what the queue accepts, so `queue()` refuses it, naming the class as the source. */
export class QueueingNoAttemptsMail extends MailMessage
{
    public static override readonly displayName: string = "QueueingNoAttemptsMail";

    public static override readonly maxAttempts: number = 0;

    public override subject(): string
    {
        return "Never queued";
    }

    public override text(): string
    {
        return "Never queued.";
    }
}
