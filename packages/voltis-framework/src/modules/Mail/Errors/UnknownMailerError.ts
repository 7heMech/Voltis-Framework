import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a mailer is asked for by a name `config/mail.ts` does not
 * declare, as in `Mail.mailer("postmark")` with no `postmark` entry under
 * `mailers`.
 */
export class UnknownMailerError extends MailError
{
    public static override readonly displayName: string = "UnknownMailerError";

    public override readonly code = "mail-unknown-mailer" as const;

    public readonly mailerName: string;

    public readonly declaredMailerNames: readonly string[];

    public constructor(mailerName: string, declaredMailerNames: readonly string[], options?: { cause?: unknown })
    {
        super(
            `No mailer is named '${mailerName}'. config/mail.ts declares: ` +
            `${declaredMailerNames.length === 0 ? "(none)" : declaredMailerNames.join(", ")}.`,
            options
        );
        this.name = "UnknownMailerError";
        this.mailerName = mailerName;
        this.declaredMailerNames = declaredMailerNames;
    }
}
