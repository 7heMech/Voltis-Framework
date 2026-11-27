import { MailTextRules } from "@voltis/modules/Mail/Composition/MailTextRules";
import { MailAttachmentProblem } from "@voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailAttachmentError } from "@voltis/modules/Mail/Errors/MailAttachmentError";

/**
 * Checks what an email says about a file it carries. A file's name and
 * media type are each written into a header of the email, so neither may
 * hold anything that could end that header and start another.
 *
 * Both are written by the application's code, so a value that cannot be
 * written as it is, is refused, as a custom header's value is.
 */
export class MailAttachmentRules
{
    public static readonly displayName: string = "MailAttachmentRules";

    // `type/subtype`, each part of the characters a registered media
    // type's name may hold, and no parameters after it.
    private static readonly MEDIA_TYPE_PATTERN: RegExp =
        /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

    /** How much of a refused value a message repeats. */
    private static readonly MAXIMUM_QUOTED_LENGTH: number = 80;

    /** How much of a long path's end a message repeats. */
    private static readonly MAXIMUM_QUOTED_PATH_LENGTH: number = 160;

    /**
     * The ellipsis character (…), written before a long path in an error
     * message to show that the path's start was cut off. The message keeps
     * the path's end, which names the file, as in "…/reports/march.pdf".
     */
    private static readonly ELLIPSIS: string = "\u2026";

    /**
     * A file's name as an email can carry it, or the reason it cannot.
     * Direction controls are removed first, so a name cannot be made to
     * read as another, such as one that hides an `.exe` behind `.pdf`.
     */
    public static normaliseName(name: unknown): string
    {
        if (typeof name !== "string")
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidName,
                "An attachment's name must be text, and not empty."
            );
        }

        const nameWithoutDirectionControls = MailTextRules.removeDirectionControls(name);

        if (nameWithoutDirectionControls.trim() === "")
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidName,
                "An attachment's name must be text, and not empty."
            );
        }

        if (
            MailTextRules.isWellFormed(nameWithoutDirectionControls) === false
            || MailTextRules.holdsControlOrLineBreak(nameWithoutDirectionControls)
        )
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidName,
                "An attachment's name holds a line break, a control character or broken text. A line break in it " +
                "would start another header of the email."
            );
        }

        return nameWithoutDirectionControls.trim();
    }

    /** A media type as an email can carry it, or the reason it cannot. */
    public static normaliseMediaType(mediaType: unknown): string
    {
        if (typeof mediaType !== "string" || MailAttachmentRules.MEDIA_TYPE_PATTERN.test(mediaType) === false)
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidMediaType,
                "An attachment's media type must be written as type/subtype with nothing after it, as " +
                `application/pdf is. Got ${MailAttachmentRules.quoteForMessage(mediaType)}.`
            );
        }

        return mediaType.toLowerCase();
    }

    /** A refused value as a message repeats it: its start, on one line. */
    public static quoteForMessage(value: unknown): string
    {
        if (typeof value !== "string")
        {
            return `a value of type ${typeof value}`;
        }

        return JSON.stringify(MailTextRules.excerptForMessage(value, MailAttachmentRules.MAXIMUM_QUOTED_LENGTH));
    }

    /**
     * A path as a message repeats it, on one line. A path longer than 160
     * characters keeps only its end, after an ellipsis, since the end
     * names the file and the start only the folders above it.
     */
    public static quotePathForMessage(path: string): string
    {
        const pathOnOneLine = MailTextRules.normaliseHeaderText(path);

        if (pathOnOneLine.length <= MailAttachmentRules.MAXIMUM_QUOTED_PATH_LENGTH)
        {
            return JSON.stringify(pathOnOneLine);
        }

        const pathEnd = pathOnOneLine.slice(-MailAttachmentRules.MAXIMUM_QUOTED_PATH_LENGTH);
        const firstCodeUnit = pathEnd.charCodeAt(0);
        const startsWithHalfACharacter = firstCodeUnit >= 0xDC00 && firstCodeUnit <= 0xDFFF;

        return JSON.stringify(`${MailAttachmentRules.ELLIPSIS}${startsWithHalfACharacter ? pathEnd.slice(1) : pathEnd}`);
    }
}
