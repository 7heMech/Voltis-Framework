import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { MailFailureReason } from "@voltis/modules/Mail/Enums/MailFailureReason";
import type { MailRecipientLists } from "@voltis/modules/Mail/Types/MailRecipientLists";

/**
 * A mail was not sent and will not be tried again: a `send()` failed, or
 * a queued mail failed on its last attempt. A queued mail's attempt that
 * will be retried dispatches nothing.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched in the process that tried to send the mail, which is a queue
 * worker for a queued one. A queued mail's failure can be reported more
 * than once, when the worker reporting it is itself lost, so a listener
 * should be safe to run twice for one message id.
 *
 * A call that was refused before the mail was built, such as a `send()`
 * inside a database transaction, dispatches nothing.
 */
export class MailFailedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "MailFailedEvent";

    public constructor(
        /** The mail's id, with its angle brackets, as its `Message-ID` header would carry it. */
        public readonly messageId: string,
        /** The mailer it was to be sent through, by its name in `config/mail.ts`. */
        public readonly mailer: string,
        /** The mail class's name, or `null` for an inline mail. */
        public readonly mailClass: string | null,
        public readonly recipients: MailRecipientLists,
        /**
         * The subject, or `null` when the mail was never built, which is
         * always so for a queued mail: the queue keeps the mail class and
         * its props, not the email they make.
         */
        public readonly subject: string | null,
        public readonly reason: MailFailureReason,
        /**
         * The failure's own message, on one line. For a queued mail whose
         * attempt passed its timeout, it is the module's own message,
         * which says that whether the mail was sent is not known.
         */
        public readonly errorMessage: string
    )
    {
        super();
    }
}
