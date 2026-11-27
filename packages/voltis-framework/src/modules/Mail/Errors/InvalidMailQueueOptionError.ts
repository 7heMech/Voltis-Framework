import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown by `queue()` when an option is outside what a queued mail can
 * take: one the call passed, or one the mail class declares. `option`
 * names it.
 */
export class InvalidMailQueueOptionError extends MailError
{
    public static override readonly displayName: string = "InvalidMailQueueOptionError";

    public override readonly code = "mail-queue-option-invalid" as const;

    public readonly mailName: string;

    public readonly option: string;

    public constructor(mailName: string, option: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(`${mailName} cannot be queued: its '${option}' option ${problemDescription}`, options);
        this.name = "InvalidMailQueueOptionError";
        this.mailName = mailName;
        this.option = option;
    }
}
