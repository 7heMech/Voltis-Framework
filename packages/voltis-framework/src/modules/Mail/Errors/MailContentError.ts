import type { MailContentProblem } from "#voltis/modules/Mail/Enums/MailContentProblem";
import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a mail cannot be built from what it was given: no subject,
 * no body, nobody to send it to, nobody to send it from, or a body that is
 * not what a body can be. `problem` says which, and `mailName` names the
 * mail class, or says it was an inline mail.
 */
export class MailContentError extends MailError
{
    public static override readonly displayName: string = "MailContentError";

    public override readonly code = "mail-content" as const;

    public readonly problem: MailContentProblem;

    public readonly mailName: string;

    public constructor(problem: MailContentProblem, mailName: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(`${mailName} cannot be sent: ${problemDescription}`, options);
        this.name = "MailContentError";
        this.problem = problem;
        this.mailName = mailName;
    }
}
