import type { MailAttachment } from "#voltis/modules/Mail/MailAttachment";
import type { MailAddressInput } from "#voltis/modules/Mail/Types/MailAddressInput";
import type { MailHeaders } from "#voltis/modules/Mail/Types/MailHeaders";
import type { MailHtmlBody } from "#voltis/modules/Mail/Types/MailHtmlBody";
import type { MailRecipients } from "#voltis/modules/Mail/Types/MailRecipients";

/**
 * A mail written where it is sent, with no class of its own: a subject
 * and at least one body.
 *
 *   ```ts
 *   await Mail.to("ops@example.com").send({ subject: "Disk nearly full", text: "web-1 is 91% full." });
 *   ```
 */
export type InlineMail = {
    readonly subject: string;
    readonly text?: string;
    readonly html?: MailHtmlBody;
    readonly headers?: MailHeaders;
    readonly from?: MailAddressInput;
    readonly replyTo?: MailRecipients;
    readonly attachments?: readonly MailAttachment[];
};
