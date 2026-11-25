import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown in a queue worker when a queued mail's stored data is not what
 * `queue()` writes, so the mail cannot be built from it: the row was
 * written by other code, edited by hand, or queued by a newer version of
 * the application. `field` names what was wrong. The job fails as any
 * other does, and its row stays in the failed jobs table.
 */
export class QueuedMailPayloadError extends MailError
{
    public static override readonly displayName: string = "QueuedMailPayloadError";

    public override readonly code = "mail-queued-payload-invalid" as const;

    public readonly field: string;

    public constructor(field: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `A queued mail cannot be sent: '${field}' in its stored data ${problemDescription} The data is not what ` +
            "queue() writes, so other code wrote the row, it was edited by hand, or a newer version of the " +
            "application queued it.",
            options
        );
        this.name = "QueuedMailPayloadError";
        this.field = field;
    }
}
