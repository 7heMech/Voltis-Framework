import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/** What the mail's `subject()` throws: a mistake in the mail class's own code. */
export class QueueingSubjectFailure extends Error
{
    public constructor()
    {
        super("the subject could not be worked out");
        this.name = "QueueingSubjectFailure";
    }
}

/**
 * A mail class whose `subject()` throws. `queue()` builds nothing, so
 * it accepts the mail, and the mistake shows where the mail is built:
 * in the delivery.
 */
export class QueueingBrokenSubjectMail extends MailMessage<{ readonly orderId: string }>
{
    public static override readonly displayName: string = "QueueingBrokenSubjectMail";

    public override subject(): string
    {
        throw new QueueingSubjectFailure();
    }

    public override text(): string
    {
        return `Order ${this.props.orderId}.`;
    }
}
