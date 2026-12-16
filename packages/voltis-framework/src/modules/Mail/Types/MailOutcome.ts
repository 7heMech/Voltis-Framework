import type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";
import type { MailRecipientLists } from "#voltis/modules/Mail/Types/MailRecipientLists";

/**
 * What became of one mail, as the module reports it: the same facts for a
 * mail sent at once and for a queued one. `subject` is `null` for a mail
 * that was never built, and `sender` when nothing had settled who the
 * mail is from.
 */
export type MailOutcome = {
    readonly messageId: string;
    readonly mailerName: string;

    /** The mail class's name, or `null` for an inline mail. */
    readonly mailClassName: string | null;

    readonly recipients: MailRecipientLists;
    readonly subject: string | null;
    readonly sender: MailAddress | null;

    /** How many attempts the mail has had: one for a `send()`, the attempt's number for a queued mail. */
    readonly attempts: number;
};
