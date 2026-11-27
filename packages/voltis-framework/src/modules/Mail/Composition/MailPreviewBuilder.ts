import type { MailPreview } from "@voltis/modules/Mail/Types/MailPreview";
import type { OutgoingAttachment } from "@voltis/modules/Mail/Types/OutgoingAttachment";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";

/**
 * Turns a mail that was built, and will not be sent, into what
 * `preview()` hands back: its text as it stands, its files described,
 * and its HTML body made showable in a browser.
 *
 * An email names a file it embeds by a `cid:` address, which points at
 * another part of the same email. A browser has no such part to look
 * in, so each of those addresses is written here as a `data:` address
 * that holds the file itself.
 */
export class MailPreviewBuilder
{
    public static readonly displayName: string = "MailPreviewBuilder";

    public static previewOf(outgoingMail: OutgoingMail): MailPreview
    {
        return {
            subject: outgoingMail.subject,
            from: outgoingMail.from,
            to: outgoingMail.to,
            cc: outgoingMail.cc,
            bcc: outgoingMail.bcc,
            replyTo: outgoingMail.replyTo,
            html: outgoingMail.html === null
                ? null
                : MailPreviewBuilder.htmlShowingEmbeddedFiles(outgoingMail.html, outgoingMail.attachments),
            text: outgoingMail.text,
            headers: outgoingMail.headers,
            files: outgoingMail.attachments.map((attachment) =>
            {
                return {
                    name: attachment.name,
                    mediaType: attachment.mediaType,
                    sizeInBytes: attachment.content.byteLength,
                    isEmbedded: attachment.contentId !== null,
                };
            }),
        };
    }

    /**
     * The HTML with each embedded file's `cid:` address written as a
     * `data:` address. A content id is a UUID the framework made, and a
     * `data:` address here holds only a media type and base64 text, so
     * neither can end the attribute it sits in.
     */
    private static htmlShowingEmbeddedFiles(html: string, attachments: readonly OutgoingAttachment[]): string
    {
        let showableHtml = html;

        for (const attachment of attachments)
        {
            if (attachment.contentId !== null)
            {
                showableHtml = showableHtml.replaceAll(
                    `cid:${attachment.contentId}`,
                    MailPreviewBuilder.dataAddressOf(attachment)
                );
            }
        }

        return showableHtml;
    }

    private static dataAddressOf(attachment: OutgoingAttachment): string
    {
        const base64Content = Buffer
            .from(attachment.content.buffer, attachment.content.byteOffset, attachment.content.byteLength)
            .toString("base64");

        return `data:${attachment.mediaType};base64,${base64Content}`;
    }
}
