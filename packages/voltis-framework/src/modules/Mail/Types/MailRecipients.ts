import type { MailAddressInput } from "@voltis/modules/Mail/Types/MailAddressInput";

/** What `to()`, `cc()`, `bcc()` and `replyTo()` take: one address, or several. */
export type MailRecipients = MailAddressInput | readonly MailAddressInput[];
