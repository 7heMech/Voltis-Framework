import { MailAddressRules } from "@voltis/modules/Mail/Composition/MailAddressRules";
import type {
    MailConfigShape,
    MailerConfig,
    MailHistoryConfig,
    MailQueueConfig,
    SmtpMailerConfig,
} from "@voltis/modules/Mail/Config/MailConfig";
import { MailDriverName } from "@voltis/modules/Mail/Enums/MailDriverName";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { InvalidMailAddressError } from "@voltis/modules/Mail/Errors/InvalidMailAddressError";
import { MailConfigInvalidError } from "@voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailHistorySchemaSql } from "@voltis/modules/Mail/History/MailHistorySchemaSql";
import { MailValueDomain } from "@voltis/modules/Mail/Internal/MailValueDomain";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";

/**
 * Checks the `mail.*` tree at boot, so a mistake surfaces as a clear
 * `MailConfigInvalidError` naming the exact key, never later as a failure
 * on the first mail the app sends. Whether a named database or queue
 * connection exists is checked in the module's `boot()`, which can see
 * the other modules' settings.
 *
 * No message here repeats a value, so a password written under the wrong
 * key never reaches a log through one.
 */
export class MailConfigValidator
{
    public static readonly displayName: string = "MailConfigValidator";

    private static readonly MAXIMUM_PORT: number = 65_535;

    /**
     * An unquoted identifier, because the table's name is interpolated into
     * the SQL `mail:install-table` runs.
     */
    private static readonly TABLE_NAME_PATTERN: RegExp = /^[A-Za-z_][A-Za-z0-9_]*$/u;

    /**
     * Postgres keeps 63 bytes of a name, and the table's indexes are
     * named after it, so its name leaves room for the longest suffix.
     */
    private static readonly MAXIMUM_TABLE_NAME_BYTES: number = 63 - MailHistorySchemaSql.LONGEST_INDEX_SUFFIX_BYTES;

    public static validate(mailConfig: MailConfigShape): void
    {
        MailConfigValidator.validateMailers(mailConfig);
        MailConfigValidator.validateSender(mailConfig);
        MailConfigValidator.validateQueue(mailConfig.queue);
        MailConfigValidator.validateHistory(mailConfig.history);
    }

    private static validateMailers(mailConfig: MailConfigShape): void
    {
        const mailers: unknown = mailConfig.mailers;

        if (typeof mailers !== "object" || mailers === null || Array.isArray(mailers) || Object.keys(mailers).length === 0)
        {
            throw new MailConfigInvalidError("mail.mailers", "must be an object holding at least one mailer, by name.");
        }

        for (const [mailerName, mailerConfig] of Object.entries(mailConfig.mailers))
        {
            MailConfigValidator.validateMailer(mailerName, mailerConfig);
        }

        if (typeof mailConfig.default !== "string" || Object.hasOwn(mailConfig.mailers, mailConfig.default) === false)
        {
            throw new MailConfigInvalidError(
                "mail.default",
                `must name one of the mailers config/mail.ts declares: ${Object.keys(mailConfig.mailers).join(", ")}.`
            );
        }
    }

    private static validateMailer(mailerName: string, mailerConfig: MailerConfig): void
    {
        const keyPath = `mail.mailers.${mailerName}`;
        const driver: unknown = typeof mailerConfig === "object" && mailerConfig !== null
            ? Reflect.get(mailerConfig, "driver")
            : undefined;

        if (driver === MailDriverName.Log)
        {
            return;
        }

        if (driver !== MailDriverName.Smtp)
        {
            throw new MailConfigInvalidError(
                `${keyPath}.driver`,
                `must be '${MailDriverName.Smtp}' or '${MailDriverName.Log}', the drivers mail has.`
            );
        }

        MailConfigValidator.validateSmtpMailer(keyPath, mailerConfig as SmtpMailerConfig);
    }

    private static validateSmtpMailer(keyPath: string, smtpConfig: SmtpMailerConfig): void
    {
        if (typeof smtpConfig.host !== "string" || smtpConfig.host.trim() === "" || /\s/u.test(smtpConfig.host))
        {
            throw new MailConfigInvalidError(`${keyPath}.host`, "must be the mail server's host name or address, with no spaces.");
        }

        if (smtpConfig.port !== undefined
            && (Number.isSafeInteger(smtpConfig.port) === false
                || smtpConfig.port < 1
                || smtpConfig.port > MailConfigValidator.MAXIMUM_PORT))
        {
            throw new MailConfigInvalidError(
                `${keyPath}.port`,
                `must be a whole number from 1 to ${MailConfigValidator.MAXIMUM_PORT}.`
            );
        }

        MailConfigValidator.requireFilledTextOrNull(smtpConfig.username, `${keyPath}.username`);
        MailConfigValidator.requireFilledTextOrNull(smtpConfig.password, `${keyPath}.password`);

        if ((smtpConfig.username ?? null) === null && (smtpConfig.password ?? null) !== null)
        {
            throw new MailConfigInvalidError(`${keyPath}.username`, "must be set when a password is: a login needs both.");
        }

        if (smtpConfig.encryption !== undefined
            && smtpConfig.encryption !== MailEncryption.StartTls
            && smtpConfig.encryption !== MailEncryption.Tls
            && smtpConfig.encryption !== MailEncryption.None)
        {
            throw new MailConfigInvalidError(
                `${keyPath}.encryption`,
                `must be '${MailEncryption.StartTls}', '${MailEncryption.Tls}' or '${MailEncryption.None}'.`
            );
        }

        MailConfigValidator.requireTimerWindow(smtpConfig.connectTimeout, `${keyPath}.connectTimeout`);
        MailConfigValidator.requireTimerWindow(smtpConfig.greetingTimeout, `${keyPath}.greetingTimeout`);
        MailConfigValidator.requireTimerWindow(smtpConfig.idleTimeout, `${keyPath}.idleTimeout`);

        if (smtpConfig.pool !== undefined && typeof smtpConfig.pool !== "boolean")
        {
            throw new MailConfigInvalidError(`${keyPath}.pool`, "must be true or false.");
        }
    }

    /**
     * The sender's address is checked by the rules every address is. The
     * rule's own error carries the address, so it is not passed on: the
     * config error names the key and the problem alone.
     */
    private static validateSender(mailConfig: MailConfigShape): void
    {
        if (mailConfig.from === undefined)
        {
            return;
        }

        try
        {
            MailAddressRules.normalise(mailConfig.from, "mail.from");
        }
        catch (addressError)
        {
            if (addressError instanceof InvalidMailAddressError)
            {
                throw new MailConfigInvalidError(
                    "mail.from",
                    "must hold an address mail can be sent from, as in { address: 'hello@example.com', name: 'Example' }, " +
                    "and its name, when it has one, must be text.",
                    { cause: addressError }
                );
            }

            throw addressError;
        }
    }

    private static validateQueue(queueConfig: MailQueueConfig | undefined): void
    {
        if (queueConfig === undefined)
        {
            return;
        }

        MailConfigValidator.requireNameOrNull(queueConfig.connection, "mail.queue.connection");

        if (queueConfig.queue !== undefined
            && queueConfig.queue !== null
            && QueueValueDomain.APP_QUEUE_NAME.accepts(queueConfig.queue) === false)
        {
            throw new MailConfigInvalidError("mail.queue.queue", `${QueueValueDomain.APP_QUEUE_NAME.requirement} Or null, for the default queue.`);
        }

        if (queueConfig.maxAttempts !== undefined && QueueValueDomain.MAX_ATTEMPTS.accepts(queueConfig.maxAttempts) === false)
        {
            throw new MailConfigInvalidError("mail.queue.maxAttempts", QueueValueDomain.MAX_ATTEMPTS.requirement);
        }

        if (queueConfig.backoff !== undefined && QueueValueDomain.BACKOFF.accepts(queueConfig.backoff) === false)
        {
            throw new MailConfigInvalidError("mail.queue.backoff", QueueValueDomain.BACKOFF.requirement);
        }
    }

    private static validateHistory(historyConfig: MailHistoryConfig | undefined): void
    {
        if (historyConfig === undefined)
        {
            return;
        }

        if (historyConfig.enabled !== undefined && typeof historyConfig.enabled !== "boolean")
        {
            throw new MailConfigInvalidError("mail.history.enabled", "must be true or false.");
        }

        MailConfigValidator.requireNameOrNull(historyConfig.connection, "mail.history.connection");
        MailConfigValidator.requireNameOrNull(historyConfig.prune?.queueConnection, "mail.history.prune.queueConnection");

        if (historyConfig.table !== undefined)
        {
            MailConfigValidator.validateTableName(historyConfig.table);
        }

        if (historyConfig.retention !== undefined)
        {
            const retentionMs = MailValueDomain.fixedMillisecondsOf(historyConfig.retention);

            if (retentionMs === null || retentionMs <= 0)
            {
                throw new MailConfigInvalidError(
                    "mail.history.retention",
                    "must be a Duration of a fixed length, so not months or years, and longer than zero."
                );
            }
        }
    }

    private static validateTableName(tableName: unknown): void
    {
        if (typeof tableName !== "string" || MailConfigValidator.TABLE_NAME_PATTERN.test(tableName) === false)
        {
            throw new MailConfigInvalidError(
                "mail.history.table",
                "must be a plain identifier: letters, digits and underscores, not starting with a digit."
            );
        }

        if (Buffer.byteLength(tableName, "utf8") > MailConfigValidator.MAXIMUM_TABLE_NAME_BYTES)
        {
            throw new MailConfigInvalidError(
                "mail.history.table",
                `must be at most ${MailConfigValidator.MAXIMUM_TABLE_NAME_BYTES} bytes long, so the indexes named after it fit ` +
                "in the 63 bytes Postgres keeps of a name."
            );
        }
    }

    /** Each of a mailer's waits arms a timer, so it stops where a timer does. */
    private static requireTimerWindow(duration: unknown, configKeyPath: string): void
    {
        if (duration === undefined)
        {
            return;
        }

        const milliseconds = MailValueDomain.fixedMillisecondsOf(duration);

        if (milliseconds === null || milliseconds <= 0 || milliseconds > MailValueDomain.MAXIMUM_TIMER_WINDOW_MS)
        {
            throw new MailConfigInvalidError(
                configKeyPath,
                "must be a Duration of a fixed length, so not months or years, longer than zero and no longer than a " +
                "timer can run, which is a little under 25 days."
            );
        }
    }

    private static requireFilledTextOrNull(value: unknown, configKeyPath: string): void
    {
        if (value === undefined || value === null)
        {
            return;
        }

        if (typeof value !== "string" || value === "")
        {
            throw new MailConfigInvalidError(
                configKeyPath,
                "must be text that is not empty, or null when the mail server asks for no login."
            );
        }
    }

    private static requireNameOrNull(value: unknown, configKeyPath: string): void
    {
        if (value === undefined || value === null)
        {
            return;
        }

        if (typeof value !== "string" || value.trim() === "")
        {
            throw new MailConfigInvalidError(configKeyPath, "must be a connection's name, or null for the default one.");
        }
    }
}
