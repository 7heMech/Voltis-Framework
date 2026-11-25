import type { MailHistoryStatus } from "@voltis/modules/Mail/Enums/MailHistoryStatus";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { MailRecipientLists } from "@voltis/modules/Mail/Types/MailRecipientLists";

/**
 * One row of the mail history, as it is written: what became of one mail
 * on one occasion. It holds no body, since a body carries links that sign
 * someone in or reset a password.
 */
export type MailHistoryEntry = {
    readonly messageId: string;
    readonly mailerName: string;
    readonly status: MailHistoryStatus;

    /** The mail class's name, or `null` for an inline mail. */
    readonly mailClassName: string | null;

    /** The subject, or `null` for a mail that was never built. */
    readonly subject: string | null;

    /** Who the mail was from, or `null` when that was never settled. */
    readonly sender: MailAddress | null;

    readonly recipients: MailRecipientLists;

    /** How many attempts the mail had had when this was recorded. */
    readonly attempts: number;

    /** The failure's message, or `null` for a mail that was sent. */
    readonly error: string | null;
};
