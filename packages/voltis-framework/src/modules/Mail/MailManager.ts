import type { MailDriver } from "@voltis/modules/Mail/Drivers/Contracts/MailDriver";
import type { MailDispatcher } from "@voltis/modules/Mail/Internal/MailDispatcher";
import { Mailer } from "@voltis/modules/Mail/Mailer";
import type { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { PendingMail } from "@voltis/modules/Mail/PendingMail";
import type { MailRecipients } from "@voltis/modules/Mail/Types/MailRecipients";

/**
 * Sends the application's mail: the mailers `config/mail.ts` declares,
 * and the default one among them.
 *
 * Inject it into a handler, a listener or a job, and name the field
 * `mail`:
 *
 *   ```ts
 *   public constructor(private readonly mail: MailManager)
 *   {
 *       super();
 *   }
 *
 *   await this.mail.to(action.email).send(WelcomeMail, { name: action.name });
 *   ```
 *
 * The `Mail` facade and the `mail()` helper reach the same instance.
 */
export class MailManager
{
    public static readonly displayName: string = "MailManager";

    public constructor(
        private readonly settings: MailSettings,
        private readonly dispatcher: MailDispatcher
    ) {}

    /** Begin a mail to these people, sent through the default mailer. */
    public to(recipients: MailRecipients): PendingMail
    {
        return this.mailer().to(recipients);
    }

    /**
     * A mailer by the name `config/mail.ts` declares it under, or the
     * default one when no name is given. An unknown name throws
     * `UnknownMailerError`.
     */
    public mailer(mailerName?: string): Mailer
    {
        const chosenName = mailerName ?? this.settings.defaultMailerName;

        this.dispatcher.requireMailer(chosenName);

        return new Mailer(this.dispatcher, chosenName);
    }

    /**
     * What carries a manager's mail through, for the Mail module's own
     * wiring: the jobs that deliver queued mail are built with it.
     * Application code never calls this, and nothing it returns is part
     * of the public API.
     */
    public static dispatcherOf(manager: MailManager): MailDispatcher
    {
        return manager.dispatcher;
    }

    /**
     * Replaces the driver a mailer sends through. A test seam for the
     * framework's own tests, which give a mailer a driver that keeps mail
     * in memory; application code has no use for it.
     */
    public async replaceDriver(mailerName: string, driver: MailDriver): Promise<void>
    {
        await this.dispatcher.replaceDriver(mailerName, driver);
    }

    /**
     * Closes the connections the mailers hold, after which a send is
     * refused. The Mail module calls it as the application shuts down;
     * application code never does.
     */
    public async close(): Promise<void>
    {
        await this.dispatcher.close();
    }
}
