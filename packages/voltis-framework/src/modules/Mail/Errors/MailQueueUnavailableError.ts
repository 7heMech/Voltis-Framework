import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown by `queue()` in an application booted without the Queue module,
 * which is what stores a queued mail and runs it later. `send()` still
 * works there.
 */
export class MailQueueUnavailableError extends MailError
{
    public static override readonly displayName: string = "MailQueueUnavailableError";

    public override readonly code = "mail-queue-unavailable" as const;

    public readonly mailName: string;

    public constructor(mailName: string, options?: { cause?: unknown })
    {
        super(
            `${mailName} cannot be queued: this application has no Queue module, which is what stores a queued ` +
            "mail and sends it later. Send it now with send().",
            options
        );
        this.name = "MailQueueUnavailableError";
        this.mailName = mailName;
    }
}
