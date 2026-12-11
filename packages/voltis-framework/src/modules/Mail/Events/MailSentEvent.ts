import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { MailRecipientLists } from "#voltis/modules/Mail/Types/MailRecipientLists";

/**
 * A mail was handed to its mailer, which took it: a mail server accepted
 * it for at least one recipient, or the `log` mailer wrote it to the log.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched in the process that sent the mail, which is a queue worker
 * for a queued one. It carries no body, since a body holds links that
 * sign someone in or reset a password.
 */
export class MailSentEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "MailSentEvent";

    public constructor(
        /** The mail's id, with its angle brackets, as its `Message-ID` header carries it. */
        public readonly messageId: string,
        /** The mailer it was sent through, by its name in `config/mail.ts`. */
        public readonly mailer: string,
        /** The mail class's name, or `null` for an inline mail. */
        public readonly mailClass: string | null,
        public readonly recipients: MailRecipientLists,
        public readonly subject: string
    )
    {
        super();
    }
}
