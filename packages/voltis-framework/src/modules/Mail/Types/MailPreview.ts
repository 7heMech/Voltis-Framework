import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { MailHeader } from "@voltis/modules/Mail/Types/MailHeader";
import type { MailPreviewFile } from "@voltis/modules/Mail/Types/MailPreviewFile";

/**
 * What `preview()` resolves with: a mail built exactly as `send()` would
 * build it, and not sent.
 *
 * The HTML body differs from the one that would be sent in one way. A
 * file a mail view embeds is written into it as a `data:` address that
 * holds the file, so a browser can show it. The sent email names the
 * same file by a `cid:` address, which only a mail client understands.
 */
export type MailPreview = {
    readonly subject: string;
    readonly from: MailAddress;
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly bcc: readonly MailAddress[];
    readonly replyTo: readonly MailAddress[];

    /** The HTML body, or `null` for a mail with a text body alone. */
    readonly html: string | null;

    /** The text body, or `null` for a mail with an HTML body alone. */
    readonly text: string | null;

    /** The mail's own headers, beside the ones every mail has. */
    readonly headers: readonly MailHeader[];

    /** The files the mail would carry: those its HTML body embeds, then those it attaches. */
    readonly files: readonly MailPreviewFile[];
};
