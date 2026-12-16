import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/** A mail class whose own code fails while the mail is being built: its `subject()` throws. */
export class SendingBrokenSubjectMail extends MailMessage
{
    public static override readonly displayName: string = "SendingBrokenSubjectMail";

    public override subject(): string
    {
        throw new Error("the subject could not be worked out");
    }

    public override text(): string
    {
        return "A mail that is never built.";
    }
}
