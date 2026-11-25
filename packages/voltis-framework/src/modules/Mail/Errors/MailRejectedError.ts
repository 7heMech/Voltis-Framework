import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when the mail server was reached and refused the mail: it
 * accepted none of the recipients, or it refused the message itself.
 *
 * The server has judged this mail, so sending the same mail again would
 * be refused again. A queued mail is never tried again after one of
 * these, whatever attempts it asked for.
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

    public constructor(
        mailerName: string,
        rejectedAddresses: readonly string[],
        responseCode: number | null,
        problemDescription: string,
        options?: { cause?: unknown }
    )
    {
        super(
            `The mail server of the mailer '${mailerName}' refused a mail` +
            `${responseCode === null ? "" : ` (${responseCode})`}: ${problemDescription}`,
            options
        );
        this.name = "MailRejectedError";
        this.mailerName = mailerName;
        this.rejectedAddresses = rejectedAddresses;
        this.responseCode = responseCode;
    }
}
