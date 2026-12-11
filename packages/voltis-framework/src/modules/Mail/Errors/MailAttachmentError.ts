import type { MailAttachmentProblem } from "#voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a file a mail carries cannot be used: an attachment, or an
 * image a mail view embeds. `problem` says what is wrong with it.
 */
export class MailAttachmentError extends MailError
{
    public static override readonly displayName: string = "MailAttachmentError";

    public override readonly code = "mail-attachment" as const;

    public readonly problem: MailAttachmentProblem;

    public constructor(problem: MailAttachmentProblem, problemDescription: string, options?: { cause?: unknown })
    {
        super(problemDescription, options);
        this.name = "MailAttachmentError";
        this.problem = problem;
    }
}
