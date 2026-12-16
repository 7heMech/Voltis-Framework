import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a send ended without the mail server accepting or refusing
 * the mail: the server could not be reached or found, the encrypted
 * connection could not be made, the server refused the connection when
 * it greeted the client, it did not answer in time, it refused the
 * login, or it wanted a login or an encrypted connection before it would
 * take any mail; the connection closed during the send; a pooled mailer was
 * closed while the send waited for a free connection; or the caller's
 * abort signal stopped the send.
 *
 * None of these is the server's judgement of the mail, so the same mail
 * may be accepted later. A queued mail that asked for more than one
 * attempt is tried again after one of these. A send that stopped after
 * the server had taken the mail's data, through a timeout, a closed
 * connection or the abort signal, may still have been accepted by the
 * server, so a mail tried again after one can arrive twice.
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
