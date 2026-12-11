import { MailAttachmentRules } from "#voltis/modules/Mail/Composition/MailAttachmentRules";
import { MailAttachmentProblem } from "#voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailFilePlacement } from "#voltis/modules/Mail/Enums/MailFilePlacement";
import { MailAttachmentError } from "#voltis/modules/Mail/Errors/MailAttachmentError";
import type { MailAttachmentOptions } from "#voltis/modules/Mail/Types/MailAttachmentOptions";
import type { MailAttachmentSource } from "#voltis/modules/Mail/Types/MailAttachmentSource";
import type { MailBytesAttachmentOptions } from "#voltis/modules/Mail/Types/MailBytesAttachmentOptions";

/**
 * A file an email carries, which a mail class returns from
 * `attachments()`:
 *
 *   ```ts
 *   public override attachments(): MailAttachment[]
 *   {
 *       return [
 *           MailAttachment.fromPath("storage/invoices/2026-0042.pdf"),
 *           MailAttachment.fromBytes(this.props.csv, { name: "report.csv", mediaType: "text/csv" }),
 *       ];
 *   }
 *   ```
 *
 * `fromPath()` only names the file. The framework reads it when the mail
 * is sent, which for a queued mail is in the queue worker, so the file
 * must be on the host that sends.
 */
export class MailAttachment
{
    public static readonly displayName: string = "MailAttachment";

    // A registry symbol, so an attachment is recognised across copies of
    // this module, where `instanceof` would not hold.
    private static readonly BRAND: symbol = Symbol.for("voltis.mail.mailAttachment");

    /** Where the content is: a path to read, or bytes already held. */
    public readonly source: MailAttachmentSource;

    /** The name the recipient sees, or `null` to use the file's own. */
    public readonly name: string | null;

    /** The media type, or `null` to read it from the file's extension. */
    public readonly mediaType: string | null;

    private constructor(source: MailAttachmentSource, name: string | null, mediaType: string | null)
    {
        this.source = source;
        this.name = name;
        this.mediaType = mediaType;

        Object.defineProperty(this, MailAttachment.BRAND, { value: true });
        Object.freeze(this);
    }

    /**
     * A file on the local disk, by a path from the application's root
     * folder or an absolute one. Its name and media type are read from
     * the file unless `options` gives them.
     *
     * The file must be inside the application's root folder, unless
     * `options.allowOutsideApplicationRoot` is `true`:
     *
     *   ```ts
     *   MailAttachment.fromPath("/var/exports/report.pdf", { allowOutsideApplicationRoot: true })
     *   ```
     *
     * A path outside it, one that names a directory or a symbolic link,
     * and one that leads through a symbolic link are each refused when
     * the mail is sent, with `MailAttachmentError`.
     */
    public static fromPath(path: string, options?: MailAttachmentOptions): MailAttachment
    {
        if (typeof path !== "string" || path.trim() === "")
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidPath,
                "MailAttachment.fromPath() takes the file's path as text, from the application's root folder or absolute."
            );
        }

        return new MailAttachment(
            {
                kind: "path",
                path: path,
                placement: options?.allowOutsideApplicationRoot === true
                    ? MailFilePlacement.Anywhere
                    : MailFilePlacement.InsideApplicationRoot,
            },
            options?.name === undefined ? null : MailAttachmentRules.normaliseName(options.name),
            options?.mediaType === undefined ? null : MailAttachmentRules.normaliseMediaType(options.mediaType)
        );
    }

    /**
     * Content the application holds in memory, such as a report it has
     * just built, with the name and the media type the recipient sees.
     *
     * Bytes are not plain data, so they cannot be a queued mail's props:
     * build them inside `attachments()`, which runs where the mail is
     * sent.
     */
    public static fromBytes(bytes: Uint8Array, options: MailBytesAttachmentOptions): MailAttachment
    {
        if ((bytes instanceof Uint8Array) === false)
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidBytes,
                "MailAttachment.fromBytes() takes the content as a Uint8Array. Encode text with new TextEncoder().encode(text)."
            );
        }

        return new MailAttachment(
            { kind: "bytes", bytes: bytes },
            MailAttachmentRules.normaliseName(options?.name),
            MailAttachmentRules.normaliseMediaType(options?.mediaType)
        );
    }

    public static isMailAttachment(candidate: unknown): candidate is MailAttachment
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[MailAttachment.BRAND] === true;
    }
}
