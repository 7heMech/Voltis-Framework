import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a mail is sent or queued after the application has begun
 * to shut down and the Mail module has closed its drivers. Nothing is
 * listening to the result by then, and the connections a send needs are
 * gone.
 */
export class MailClosedError extends MailError
{
    public static override readonly displayName: string = "MailClosedError";

    public override readonly code = "mail-closed" as const;

    public readonly mailName: string;

    public constructor(mailName: string, options?: { cause?: unknown })
    {
        super(
            `${mailName} cannot be sent or queued: the application is shutting down, and the Mail module has ` +
            "closed its connections to the mail server.",
            options
        );
        this.name = "MailClosedError";
        this.mailName = mailName;
    }
}
