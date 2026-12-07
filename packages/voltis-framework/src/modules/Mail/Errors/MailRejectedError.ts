import { ErrorLogDetails } from "@voltis/modules/Logging/ErrorLogDetails";
import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when the mail server was reached and refused the mail: it
 * accepted none of the recipients, or it refused the message itself.
 *
 * `isPermanent` says whether the refusal is final. An SMTP reply code of
 * 5xx, such as 550 for a mailbox that does not exist, is: the server
 * would refuse the same mail again. A code of 4xx, such as 451 from a
 * server that greylists, means the server may accept the same mail when
 * it is sent again later. A queued mail refused permanently is not tried
 * again, whatever attempts it asked for; one refused temporarily is tried
 * again while it has attempts left.
 *
 * `rejectedAddresses` are the recipients the server refused, and
 * `responseCode` the server's own status, such as 550, when it gave one.
 */
export class MailRejectedError extends MailError
{
    public static override readonly displayName: string = "MailRejectedError";

    public override readonly code = "mail-rejected" as const;

    public readonly mailerName: string;

    public readonly rejectedAddresses: readonly string[];

    public readonly responseCode: number | null;

    public readonly isPermanent: boolean;

    public constructor(
        mailerName: string,
        rejectedAddresses: readonly string[],
        responseCode: number | null,
        isPermanent: boolean,
        problemDescription: string,
        options?: { cause?: unknown }
    )
    {
        super(
            `The mail server of the mailer '${mailerName}' refused a mail` +
            `${responseCode === null ? "" : ` (${responseCode})`}` +
            `${isPermanent ? "" : ", and said the refusal is temporary"}: ${problemDescription}`,
            options
        );
        this.name = "MailRejectedError";
        this.mailerName = mailerName;
        this.rejectedAddresses = rejectedAddresses;
        this.responseCode = responseCode;
        this.isPermanent = isPermanent;

        // The refused addresses are personal data: a log names the mailer,
        // the reply code and whether the refusal is permanent, not who.
        ErrorLogDetails.leaveOut(this, ["rejectedAddresses"]);
    }
}
