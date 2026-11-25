import type { UnqueueableMailReason } from "@voltis/modules/Mail/Enums/UnqueueableMailReason";
import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown by `queue()` for a mail that `send()` would take but the queue
 * cannot carry. A queued mail is stored as its class and props, or as an
 * inline mail's subject and text, and built by the worker that sends it,
 * so everything stored must be plain data. `reason` says what is not.
 */
export class UnqueueableMailError extends MailError
{
    public static override readonly displayName: string = "UnqueueableMailError";

    public override readonly code = "mail-unqueueable" as const;

    public readonly mailName: string;

    public readonly reason: UnqueueableMailReason;

    public constructor(
        mailName: string,
        reason: UnqueueableMailReason,
        problemDescription: string,
        options?: { cause?: unknown }
    )
    {
        super(`${mailName} cannot be queued: ${problemDescription}`, options);
        this.name = "UnqueueableMailError";
        this.mailName = mailName;
        this.reason = reason;
    }
}
