import type { MailDispatcher } from "#voltis/modules/Mail/Internal/MailDispatcher";
import { PendingMail } from "#voltis/modules/Mail/PendingMail";
import type { MailRecipients } from "#voltis/modules/Mail/Types/MailRecipients";

/**
 * One mailer of `config/mail.ts`, by name: what `Mail.mailer("smtp")`
 * returns, to send through that mailer in place of the default one.
 *
 * Application code is given this as a type and never builds one.
 */
export class Mailer
{
    public static readonly displayName: string = "Mailer";

    public constructor(
        private readonly dispatcher: MailDispatcher,
        private readonly mailerName: string
    ) {}

    /** The mailer's name, as `config/mail.ts` declares it. */
    public get name(): string
    {
        return this.mailerName;
    }

    /** Begin a mail to these people, sent through this mailer. */
    public to(recipients: MailRecipients): PendingMail
    {
        return new PendingMail(this.dispatcher, this.mailerName, recipients);
    }
}
