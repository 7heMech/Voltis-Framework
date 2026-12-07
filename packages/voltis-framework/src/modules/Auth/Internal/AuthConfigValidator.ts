import type {
    AuthConfigShape,
    AuthImpersonationConfig,
    AuthMailConfig,
    AuthPagesConfig,
} from "@voltis/modules/Auth/Config/AuthConfig";
import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthValueDomain } from "@voltis/modules/Auth/Internal/AuthValueDomain";
import { LocalPathRule } from "@voltis/modules/Auth/Internal/LocalPathRule";
import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";

/**
 * Checks the `auth.*` tree at boot, so a mistake surfaces as a clear
 * `AuthConfigInvalidError` naming the exact key, never later as a
 * redirect to another site or a link that never expires. No message
 * repeats the value it refuses. Whether a queue connection it names
 * exists is checked in the module's `boot()`, which can see the queue's
 * settings.
 */
export class AuthConfigValidator
{
    public static readonly displayName: string = "AuthConfigValidator";

    /** Every page `auth.pages` must name. */
    private static readonly PAGE_NAMES: readonly (keyof AuthPagesConfig)[] = [
        "signIn",
        "home",
        "verifyEmail",
        "resetPassword",
        "setPassword",
        "magicLink",
    ];

    /**
     * An unquoted identifier, because a table's name is interpolated
     * into the SQL `auth:install-tables` runs.
     */
    private static readonly TABLE_NAME_PATTERN: RegExp = /^[A-Za-z_][A-Za-z0-9_]*$/u;

    /**
     * The bytes kept free in a table's name for the names of the
     * indexes built from it, inside the longest identifier Postgres
     * keeps whole: it truncates anything longer, silently, which could
     * leave two indexes one name.
     */
    public static readonly INDEX_NAME_SUFFIX_BYTES: number = 24;

    private static readonly MAXIMUM_TABLE_NAME_BYTES: number = 63 - AuthConfigValidator.INDEX_NAME_SUFFIX_BYTES;

    public static validate(authConfig: AuthConfigShape): void
    {
        AuthConfigValidator.validatePages(authConfig.pages);
        AuthConfigValidator.validateLinksAndCodes(authConfig);
        AuthConfigValidator.validateTableNames(authConfig);
        AuthConfigValidator.validateImpersonation(authConfig.impersonation);
        AuthConfigValidator.validateMail(authConfig.mail);
        AuthConfigValidator.validateStreams(authConfig);
        AuthConfigValidator.validateQueueConnectionName(authConfig.prune?.queueConnection, "auth.prune.queueConnection");
    }

    private static validatePages(pages: unknown): void
    {
        if (typeof pages !== "object" || pages === null)
        {
            throw new AuthConfigInvalidError(
                "auth.pages",
                `must name the app's auth pages: ${AuthConfigValidator.PAGE_NAMES.join(", ")}.`
            );
        }

        for (const pageName of AuthConfigValidator.PAGE_NAMES)
        {
            if (LocalPathRule.accepts(Reflect.get(pages, pageName)) === false)
            {
                throw new AuthConfigInvalidError(`auth.pages.${pageName}`, LocalPathRule.REQUIREMENT);
            }
        }
    }

    /**
     * Every one of these is stored as a time a link or a code stops
     * working, or compared with a stored time, and none arms a timer.
     * So the only upper edge is the latest time that can be stored.
     */
    private static validateLinksAndCodes(authConfig: AuthConfigShape): void
    {
        AuthConfigValidator.validateDuration(authConfig.passwords?.linkExpiry, "auth.passwords.linkExpiry");
        AuthConfigValidator.validateDuration(authConfig.passwords?.firstPasswordLinkExpiry, "auth.passwords.firstPasswordLinkExpiry");
        AuthConfigValidator.validateDuration(authConfig.passwords?.resendAfter, "auth.passwords.resendAfter");
        AuthConfigValidator.validateDuration(authConfig.verification?.codeExpiry, "auth.verification.codeExpiry");
        AuthConfigValidator.validateDuration(authConfig.verification?.resendAfter, "auth.verification.resendAfter");
        AuthConfigValidator.validateDuration(authConfig.magicLinks?.linkExpiry, "auth.magicLinks.linkExpiry");
        AuthConfigValidator.validateDuration(authConfig.magicLinks?.resendAfter, "auth.magicLinks.resendAfter");
        AuthConfigValidator.validateDuration(authConfig.emailChange?.pendingExpiry, "auth.emailChange.pendingExpiry");
        AuthConfigValidator.requireChangeToOutliveItsCode(authConfig);

        const maxAttempts: unknown = authConfig.verification?.maxAttempts;

        if (maxAttempts !== undefined && (typeof maxAttempts !== "number" || Number.isSafeInteger(maxAttempts) === false || maxAttempts < 1))
        {
            throw new AuthConfigInvalidError(
                "auth.verification.maxAttempts",
                "must be a whole number of wrong tries, at least 1 and small enough to count with exactly."
            );
        }
    }

    /**
     * A change of address is confirmed with its code, so the change
     * must wait at least as long as a code works: one dropped sooner
     * would leave a code in a mailbox that still looks usable and
     * confirms nothing. Both lengths have passed `validateDuration()`.
     */
    private static requireChangeToOutliveItsCode(authConfig: AuthConfigShape): void
    {
        const pendingExpiryMs = AuthValueDomain.fixedMillisecondsOf(authConfig.emailChange?.pendingExpiry)
            ?? AuthSettings.DEFAULT_EMAIL_CHANGE_PENDING_EXPIRY_MS;
        const codeExpiryMs = AuthValueDomain.fixedMillisecondsOf(authConfig.verification?.codeExpiry)
            ?? AuthSettings.DEFAULT_VERIFICATION_CODE_EXPIRY_MS;

        if (pendingExpiryMs < codeExpiryMs)
        {
            throw new AuthConfigInvalidError(
                "auth.emailChange.pendingExpiry",
                "must not be shorter than auth.verification.codeExpiry: a change of address is confirmed with its " +
                "code, so it must wait at least as long as the code works."
            );
        }
    }

    /**
     * Checks a setting that is a length of time: a `Duration` of a fixed
     * length, above zero, whose end can still be stored when it starts
     * now.
     */
    private static validateDuration(duration: unknown, configKeyPath: string): void
    {
        if (duration === undefined)
        {
            return;
        }

        const milliseconds = AuthValueDomain.fixedMillisecondsOf(duration);

        if (milliseconds === null
            || milliseconds <= 0
            || Clock.now().toEpochMilliseconds() + milliseconds > AuthValueDomain.MAXIMUM_EPOCH_MS)
        {
            throw new AuthConfigInvalidError(
                configKeyPath,
                "must be a Duration of a fixed length, so not months or years, longer than zero, " +
                "and short enough that the time it ends can be stored."
            );
        }
    }

    /**
     * Each table has its own rows, so two settings naming one table
     * would have one kind of link read as another.
     */
    private static validateTableNames(authConfig: AuthConfigShape): void
    {
        const tableNamesByKey: readonly (readonly [string, unknown])[] = [
            ["auth.passwords.table", authConfig.passwords?.table ?? AuthSettings.DEFAULT_RESET_TOKENS_TABLE_NAME],
            ["auth.verification.table", authConfig.verification?.table ?? AuthSettings.DEFAULT_VERIFICATION_CODES_TABLE_NAME],
            ["auth.magicLinks.table", authConfig.magicLinks?.table ?? AuthSettings.DEFAULT_MAGIC_LINKS_TABLE_NAME],
        ];
        const keysByTableName = new Map<string, string>();

        for (const [configKeyPath, tableName] of tableNamesByKey)
        {
            AuthConfigValidator.validateTableName(tableName, configKeyPath);

            const lowerCaseName = (tableName as string).toLowerCase();
            const keyAlreadyNamingIt = keysByTableName.get(lowerCaseName);

            if (keyAlreadyNamingIt !== undefined)
            {
                throw new AuthConfigInvalidError(
                    configKeyPath,
                    `names the same table as ${keyAlreadyNamingIt}. Each of the three tables must have a name of its own.`
                );
            }

            keysByTableName.set(lowerCaseName, configKeyPath);
        }
    }

    private static validateTableName(tableName: unknown, configKeyPath: string): void
    {
        if (typeof tableName !== "string" || AuthConfigValidator.TABLE_NAME_PATTERN.test(tableName) === false)
        {
            throw new AuthConfigInvalidError(
                configKeyPath,
                "must be a plain identifier: letters, digits and underscores, not starting with a digit."
            );
        }

        if (Buffer.byteLength(tableName, "utf8") > AuthConfigValidator.MAXIMUM_TABLE_NAME_BYTES)
        {
            throw new AuthConfigInvalidError(
                configKeyPath,
                `must be at most ${AuthConfigValidator.MAXIMUM_TABLE_NAME_BYTES} bytes long, so the indexes named after it fit ` +
                "in the 63 bytes Postgres keeps of a name."
            );
        }
    }

    private static validateImpersonation(impersonation: AuthImpersonationConfig | undefined): void
    {
        if (impersonation?.readOnly !== undefined && typeof impersonation.readOnly !== "boolean")
        {
            throw new AuthConfigInvalidError("auth.impersonation.readOnly", "must be true or false.");
        }

        AuthConfigValidator.validateDuration(impersonation?.maxDuration, "auth.impersonation.maxDuration");
    }

    private static validateMail(mail: AuthMailConfig | undefined): void
    {
        if (mail?.queued !== undefined && typeof mail.queued !== "boolean")
        {
            throw new AuthConfigInvalidError("auth.mail.queued", "must be true or false.");
        }

        AuthConfigValidator.validateQueueConnectionName(mail?.connection, "auth.mail.connection");

        if (mail?.queue !== undefined && mail.queue !== null && QueueValueDomain.APP_QUEUE_NAME.accepts(mail.queue) === false)
        {
            throw new AuthConfigInvalidError(
                "auth.mail.queue",
                `${QueueValueDomain.APP_QUEUE_NAME.requirement} Or null, for the default queue.`
            );
        }
    }

    /** The recheck arms a timer, so it stops where a timer does. */
    private static validateStreams(authConfig: AuthConfigShape): void
    {
        const recheckInterval: unknown = authConfig.streams?.recheckInterval;

        if (recheckInterval === undefined || recheckInterval === null)
        {
            return;
        }

        const milliseconds = AuthValueDomain.fixedMillisecondsOf(recheckInterval);

        if (milliseconds === null || milliseconds <= 0 || milliseconds > AuthValueDomain.MAXIMUM_TIMER_WINDOW_MS)
        {
            throw new AuthConfigInvalidError(
                "auth.streams.recheckInterval",
                "must be a Duration of a fixed length, so not months or years, longer than zero and no longer than a " +
                "timer can run, which is a little under 25 days. Or null, which turns the check off."
            );
        }
    }

    /**
     * Checks the shape of a queue connection's name: text, or null for
     * the default connection. Whether `config/queue.ts` declares it is
     * checked in the module's `boot()`, once that file is loaded.
     */
    private static validateQueueConnectionName(value: unknown, configKeyPath: string): void
    {
        if (value === undefined || value === null)
        {
            return;
        }

        if (typeof value !== "string" || value.trim() === "")
        {
            throw new AuthConfigInvalidError(configKeyPath, "must be a queue connection's name, or null for the default one.");
        }
    }
}
