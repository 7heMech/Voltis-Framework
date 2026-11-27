import type { Backoff } from "@voltis/modules/Job/Backoff";
import { MailAddressRules } from "@voltis/modules/Mail/Composition/MailAddressRules";
import type { MailConfigShape, MailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailValueDomain } from "@voltis/modules/Mail/Internal/MailValueDomain";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { MailerSettings } from "@voltis/modules/Mail/Types/MailerSettings";

/**
 * The mail settings as the module reads them: `config/mail.ts` with each
 * optional setting's default applied, and every duration as milliseconds.
 * Built once per boot from a tree the validator has passed.
 */
export class MailSettings
{
    public static readonly displayName: string = "MailSettings";

    /** The port a mail client submits mail on. */
    public static readonly DEFAULT_SMTP_PORT: number = 587;

    public static readonly DEFAULT_ENCRYPTION: MailEncryption = MailEncryption.StartTls;

    /**
     * How long a send waits at each step. The mail library's own
     * defaults are two minutes to connect and ten minutes of silence, far
     * longer than a request or a job should be held, so these replace
     * them.
     */
    public static readonly DEFAULT_CONNECT_TIMEOUT_MS: number = 10 * 1000;

    public static readonly DEFAULT_GREETING_TIMEOUT_MS: number = 10 * 1000;

    public static readonly DEFAULT_IDLE_TIMEOUT_MS: number = 30 * 1000;

    /** One attempt, so a queued mail is never sent twice unless it asks for more. */
    public static readonly DEFAULT_QUEUED_MAX_ATTEMPTS: number = 1;

    public static readonly DEFAULT_HISTORY_TABLE_NAME: string = "mail_history";

    public static readonly DEFAULT_HISTORY_RETENTION_MS: number = 30 * 24 * 60 * 60 * 1000;

    /** The host a message id is made on when neither `app.url` nor a sender names one. */
    public static readonly DEFAULT_APPLICATION_HOST: string = "localhost";

    // A host name as a message id can end with: no port, and no brackets
    // of an address written as a literal.
    private static readonly HOST_NAME_PATTERN: RegExp = /^[A-Za-z0-9.-]+$/;

    public readonly defaultMailerName: string;

    /** Who a mail is from when neither the call nor the mail says, or `null` when the config names nobody. */
    public readonly defaultSender: MailAddress | null;

    public readonly mailers: ReadonlyMap<string, MailerSettings>;

    /** The queue connection a queued mail goes on, or `null` for the default one. */
    public readonly queueConnectionName: string | null;

    /** The queue a queued mail goes on, or `null` for the default queue. */
    public readonly queueName: string | null;

    public readonly queuedMaxAttempts: number;

    /** How long a queued mail waits between attempts, or `null` for the queue's own setting. */
    public readonly queuedBackoff: Backoff | null;

    public readonly isHistoryEnabled: boolean;

    /** The database connection the history table is on, or `null` for the default one. */
    public readonly historyConnectionName: string | null;

    public readonly historyTableName: string;

    public readonly historyRetentionMs: number;

    /** The queue connection the history's prune runs on, or `null` for the default one. */
    public readonly historyPruneQueueConnectionName: string | null;

    /**
     * The host of `app.url`, which a mail's id is made on when no sender
     * is known at the time the mail is sent or queued.
     */
    public readonly applicationHost: string;

    private constructor(mailConfig: MailConfigShape, applicationUrl: string | null)
    {
        this.applicationHost = MailSettings.hostOf(applicationUrl);
        this.defaultMailerName = mailConfig.default;
        this.defaultSender = mailConfig.from === undefined
            ? null
            : MailAddressRules.normalise(mailConfig.from, "mail.from");
        this.mailers = new Map<string, MailerSettings>(
            Object.entries(mailConfig.mailers).map(([mailerName, mailerConfig]) =>
                [mailerName, MailSettings.mailerSettingsOf(mailerConfig)]
            )
        );
        this.queueConnectionName = mailConfig.queue?.connection ?? null;
        this.queueName = mailConfig.queue?.queue ?? null;
        this.queuedMaxAttempts = mailConfig.queue?.maxAttempts ?? MailSettings.DEFAULT_QUEUED_MAX_ATTEMPTS;
        this.queuedBackoff = mailConfig.queue?.backoff ?? null;
        this.isHistoryEnabled = mailConfig.history?.enabled ?? false;
        this.historyConnectionName = mailConfig.history?.connection ?? null;
        this.historyTableName = mailConfig.history?.table ?? MailSettings.DEFAULT_HISTORY_TABLE_NAME;
        this.historyRetentionMs = MailSettings.millisecondsOf(
            mailConfig.history?.retention, MailSettings.DEFAULT_HISTORY_RETENTION_MS
        );
        this.historyPruneQueueConnectionName = mailConfig.history?.prune?.queueConnection ?? null;
    }

    /**
     * Builds the settings from a `mail.*` tree `MailConfigValidator` has
     * passed. `applicationUrl` is `app.url`, or `null` when the
     * application declares none.
     */
    public static fromConfig(mailConfig: MailConfigShape, applicationUrl: string | null): MailSettings
    {
        return new MailSettings(mailConfig, applicationUrl);
    }

    /** The names of the mailers `config/mail.ts` declares, in the order written. */
    public mailerNames(): readonly string[]
    {
        return [...this.mailers.keys()];
    }

    private static hostOf(applicationUrl: string | null): string
    {
        if (applicationUrl === null || URL.canParse(applicationUrl) === false)
        {
            return MailSettings.DEFAULT_APPLICATION_HOST;
        }

        const hostName = new URL(applicationUrl).hostname;

        return MailSettings.HOST_NAME_PATTERN.test(hostName) ? hostName : MailSettings.DEFAULT_APPLICATION_HOST;
    }

    private static mailerSettingsOf(mailerConfig: MailerConfig): MailerSettings
    {
        if (mailerConfig.driver === "log")
        {
            return { driver: "log" };
        }

        return {
            driver: "smtp",
            host: mailerConfig.host,
            port: mailerConfig.port ?? MailSettings.DEFAULT_SMTP_PORT,
            username: mailerConfig.username ?? null,
            password: mailerConfig.password ?? null,
            encryption: mailerConfig.encryption ?? MailSettings.DEFAULT_ENCRYPTION,
            connectTimeoutMs: MailSettings.millisecondsOf(mailerConfig.connectTimeout, MailSettings.DEFAULT_CONNECT_TIMEOUT_MS),
            greetingTimeoutMs: MailSettings.millisecondsOf(mailerConfig.greetingTimeout, MailSettings.DEFAULT_GREETING_TIMEOUT_MS),
            idleTimeoutMs: MailSettings.millisecondsOf(mailerConfig.idleTimeout, MailSettings.DEFAULT_IDLE_TIMEOUT_MS),
            isPooled: mailerConfig.pool ?? false,
        };
    }

    private static millisecondsOf(duration: unknown, defaultMilliseconds: number): number
    {
        if (duration === undefined)
        {
            return defaultMilliseconds;
        }

        return MailValueDomain.fixedMillisecondsOf(duration) ?? defaultMilliseconds;
    }
}
