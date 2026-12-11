import type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";
import type { MailRecipientLists } from "#voltis/modules/Mail/Types/MailRecipientLists";

/**
 * What a queued mail that will not be tried again is reported with, read
 * from its stored data: the facts a `MailFailedEvent` and a history row
 * carry, and nothing a worker would need to build the mail.
 */
export type QueuedMailReportFacts = {
    readonly messageId: string;
    readonly mailer: string;

    /** The mail class's name, or `null` for an inline mail. */
    readonly mailClassName: string | null;

    readonly recipients: MailRecipientLists;

    /** The sender the call named, or `null` when it named none. */
    readonly sender: MailAddress | null;
};
