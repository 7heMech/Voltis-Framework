import type { MailDriver } from "@voltis/modules/Mail/Drivers/Contracts/MailDriver";
import type { MailHistory } from "@voltis/modules/Mail/History/MailHistory";
import type { MailHistoryTableInstaller } from "@voltis/modules/Mail/History/MailHistoryTableInstaller";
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
        private readonly dispatcher: MailDispatcher,
        private readonly history: MailHistory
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

        this.dispatcher.requireDeclaredMailer(chosenName);

        return new Mailer(this.dispatcher, chosenName);
    }

    /** Whether the mail history is on: `mail.history.enabled` in `config/mail.ts`. */
    public get keepsHistory(): boolean
    {
        return this.history.isEnabled;
    }

    /**
     * Deletes the rows of the mail history recorded longer ago than
     * `mail.history.retention`, a chunk at a time, and answers how many
     * it deleted. `shouldStop` is asked between chunks; what a stopped
     * prune leaves, the next one deletes. The framework's hourly prune
     * and `mail:prune` both call it.
     */
    public async pruneHistory(shouldStop: () => boolean = () => false): Promise<number>
    {
        return await this.history.deleteRowsPastRetention(shouldStop);
    }

    /** The installer `mail:install-table` runs, over the configured table and connection. */
    public async historyTableInstaller(): Promise<MailHistoryTableInstaller>
    {
        return await this.history.tableInstaller();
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
     * Closes the connections the mailers hold, after which a send, a
     * queueing and a preview are refused. The Mail module calls it as
     * the application shuts down; application code never does.
     */
    public async close(): Promise<void>
    {
        await this.dispatcher.close();
    }
}
