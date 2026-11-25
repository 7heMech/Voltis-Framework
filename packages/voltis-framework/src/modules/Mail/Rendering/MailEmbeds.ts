import { MailAttachmentProblem } from "@voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailAttachmentError } from "@voltis/modules/Mail/Errors/MailAttachmentError";
import type { EmbeddedFile } from "@voltis/modules/Mail/Types/EmbeddedFile";
import { EmbeddedContent } from "@voltis/modules/View/EmbeddedContent";

/**
 * The files the mail views of one email embed, gathered while its HTML
 * body renders. A render cannot wait for a disk, so `embed()` only notes
 * the path here and hands back the id the file will be carried under.
 * The mail's composer reads each file once the render is done.
 *
 * A path embedded more than once in one email is carried once, under one
 * id, so a logo in a layout and in a component is one part of the email.
 */
export class MailEmbeds
{
    public static readonly displayName: string = "MailEmbeds";

    private readonly embeddedByPath: Map<string, EmbeddedContent> = new Map<string, EmbeddedContent>();

    /** Notes a file to carry, and answers what a mail view writes into its HTML for it. */
    public embed(path: unknown): EmbeddedContent
    {
        if (typeof path !== "string" || path.trim() === "")
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidPath,
                "embed() takes the file's path as text, from the application's root folder or absolute."
            );
        }

        const alreadyEmbedded = this.embeddedByPath.get(path);

        if (alreadyEmbedded !== undefined)
        {
            return alreadyEmbedded;
        }

        const embeddedContent = EmbeddedContent.create();

        this.embeddedByPath.set(path, embeddedContent);

        return embeddedContent;
    }

    /** Every file noted, in the order first embedded. */
    public files(): readonly EmbeddedFile[]
    {
        return [...this.embeddedByPath].map(([path, embeddedContent]) =>
        {
            return { path: path, contentId: embeddedContent.contentId };
        });
    }
}
