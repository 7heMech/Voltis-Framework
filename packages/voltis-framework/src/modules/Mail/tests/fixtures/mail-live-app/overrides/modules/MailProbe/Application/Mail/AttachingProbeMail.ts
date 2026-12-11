// Composed over `queue-live-app` as `modules/MailProbe/Application/Mail/AttachingProbeMail.ts`.
import { MailAttachment } from "#voltis/modules/Mail/MailAttachment";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/**
 * A mail that attaches the file its props name, read from the disk of
 * whichever process builds the mail: a queue worker, for a queued mail.
 */
export class AttachingProbeMail extends MailMessage<{ readonly note: string; readonly attachmentPath: string }>
{
    public static override readonly displayName: string = "AttachingProbeMail";

    public override subject(): string
    {
        return `attaching probe ${this.props.note}`;
    }

    public override text(): string
    {
        return `body of ${this.props.note}`;
    }

    public override attachments(): readonly MailAttachment[]
    {
        return [MailAttachment.fromPath(this.props.attachmentPath, { name: "attached.txt", mediaType: "text/plain" })];
    }
}
