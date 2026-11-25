import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a mail could not be handed to the mail server: the server
 * could not be reached or found, the encrypted connection could not be
 * made, the server did not answer in time, or it refused the login.
 *
 * None of these says anything about the mail itself, so the same mail may
 * be accepted later. A queued mail that asked for more than one attempt is
 * tried again after one of these.
 *
 * `transportCode` is the driver's own short code for what happened, such
 * as `ETIMEDOUT`, or `null` when it gave none.
 */
export class MailTransportError extends MailError
{
    public static override readonly displayName: string = "MailTransportError";

    public override readonly code = "mail-transport" as const;

    public readonly mailerName: string;

    public readonly transportCode: string | null;

    public constructor(mailerName: string, transportCode: string | null, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `The mailer '${mailerName}' could not hand a mail to its mail server` +
            `${transportCode === null ? "" : ` (${transportCode})`}: ${problemDescription}`,
            options
        );
        this.name = "MailTransportError";
        this.mailerName = mailerName;
        this.transportCode = transportCode;
    }
}
