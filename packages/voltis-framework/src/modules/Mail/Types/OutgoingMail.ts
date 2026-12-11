import type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";
import type { MailHeader } from "#voltis/modules/Mail/Types/MailHeader";
import type { OutgoingAttachment } from "#voltis/modules/Mail/Types/OutgoingAttachment";

/**
 * One email, ready for a driver: every field checked, both bodies
 * rendered. It is the Mail module's own form of a message, so a driver
 * for any mail server or mail API reads the same thing, and none of them
 * shapes it.
 */
export type OutgoingMail = {
    /** The message's id, with its angle brackets, as the `Message-ID` header carries it. */
    readonly messageId: string;

    readonly from: MailAddress;
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly bcc: readonly MailAddress[];
    readonly replyTo: readonly MailAddress[];
    readonly subject: string;

    /** The HTML body, or `null` for a mail with a text body alone. */
    readonly html: string | null;

    /** The text body, or `null` for a mail with an HTML body alone. */
    readonly text: string | null;

    /** The mail's own headers, beside the ones every mail has. */
    readonly headers: readonly MailHeader[];

    /** The files the mail carries: those its HTML body embeds, then those it attaches. */
    readonly attachments: readonly OutgoingAttachment[];
};
