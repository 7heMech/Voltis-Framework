import type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";

/** Everyone a mail was addressed to, by the list each was named in. */
export type MailRecipientLists = {
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly bcc: readonly MailAddress[];
};
