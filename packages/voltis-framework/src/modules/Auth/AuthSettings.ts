import type { AuthConfigShape, AuthPagesConfig } from "#voltis/modules/Auth/Config/AuthConfig";
import { AuthValueDomain } from "#voltis/modules/Auth/Internal/AuthValueDomain";
import type { AuthTableNames } from "#voltis/modules/Auth/Types/AuthTableNames";

/**
 * The auth settings as the module reads them: `config/auth.ts` with
 * each optional setting's default applied, and every length of time as
 * milliseconds. Built once per boot from a tree the validator has
 * passed.
 */
export class AuthSettings
{
    public static readonly displayName: string = "AuthSettings";

    public static readonly DEFAULT_RESET_LINK_EXPIRY_MS: number = 10 * 60 * 1000;

    public static readonly DEFAULT_FIRST_PASSWORD_LINK_EXPIRY_MS: number = 24 * 60 * 60 * 1000;

    public static readonly DEFAULT_MAGIC_LINK_EXPIRY_MS: number = 5 * 60 * 1000;

    public static readonly DEFAULT_VERIFICATION_CODE_EXPIRY_MS: number = 15 * 60 * 1000;

    public static readonly DEFAULT_VERIFICATION_MAX_ATTEMPTS: number = 5;

    /** How long a change of email address waits to be confirmed before it is dropped. */
    public static readonly DEFAULT_EMAIL_CHANGE_PENDING_EXPIRY_MS: number = 2 * 24 * 60 * 60 * 1000;

    /** How long a user waits before another reset link, code or magic link is sent to them. */
    public static readonly DEFAULT_RESEND_AFTER_MS: number = 2 * 60 * 1000;

    public static readonly DEFAULT_RESET_TOKENS_TABLE_NAME: string = "reset_tokens";

    public static readonly DEFAULT_VERIFICATION_CODES_TABLE_NAME: string = "email_verification_codes";

    public static readonly DEFAULT_MAGIC_LINKS_TABLE_NAME: string = "magic_login_links";

    public static readonly DEFAULT_IMPERSONATION_IS_READ_ONLY: boolean = true;

    public static readonly DEFAULT_IMPERSONATION_MAX_DURATION_MS: number = 60 * 60 * 1000;

    public static readonly DEFAULT_MAIL_IS_QUEUED: boolean = true;

    public static readonly DEFAULT_STREAM_RECHECK_INTERVAL_MS: number = 30 * 1000;

    /** The app's auth pages, each a path inside the app. */
    public readonly pages: AuthPagesConfig;

    public readonly resetLinkExpiryMs: number;

    public readonly firstPasswordLinkExpiryMs: number;

    public readonly resetLinkResendAfterMs: number;

    public readonly resetTokensTableName: string;

    public readonly verificationCodeExpiryMs: number;

    public readonly verificationMaxAttempts: number;

    public readonly verificationResendAfterMs: number;

    public readonly verificationCodesTableName: string;

    /**
     * How long a change of email address waits to be confirmed, from
     * when its newest code was asked for, before it is dropped.
     */
    public readonly emailChangePendingExpiryMs: number;

    public readonly magicLinkExpiryMs: number;

    public readonly magicLinkResendAfterMs: number;

    public readonly magicLinksTableName: string;

    public readonly impersonationIsReadOnly: boolean;

    public readonly impersonationMaxDurationMs: number;

    /**
     * Whether each auth mail is sent through the queue, by a job, and not
     * inside the call that asked for it.
     */
    public readonly isMailQueued: boolean;

    /**
     * The queue connection an auth mail's job is stored on, or `null` for
     * the queue's default one.
     */
    public readonly mailQueueConnectionName: string | null;

    /** The queue an auth mail's job is put on, or `null` for the queue's default one. */
    public readonly mailQueueName: string | null;

    /** How often the sessions of open streams are checked, or `null` when the check is off. */
    public readonly streamRecheckIntervalMs: number | null;

    /** The queue connection the prune runs on, or `null` for the default one. */
    public readonly pruneQueueConnectionName: string | null;

    private constructor(authConfig: AuthConfigShape)
    {
        this.pages = {
            signIn: authConfig.pages.signIn,
            home: authConfig.pages.home,
            verifyEmail: authConfig.pages.verifyEmail,
            resetPassword: authConfig.pages.resetPassword,
            setPassword: authConfig.pages.setPassword,
            magicLink: authConfig.pages.magicLink,
        };

        this.resetLinkExpiryMs = AuthSettings.millisecondsOf(
            authConfig.passwords?.linkExpiry, AuthSettings.DEFAULT_RESET_LINK_EXPIRY_MS
        );
        this.firstPasswordLinkExpiryMs = AuthSettings.millisecondsOf(
            authConfig.passwords?.firstPasswordLinkExpiry, AuthSettings.DEFAULT_FIRST_PASSWORD_LINK_EXPIRY_MS
        );
        this.resetLinkResendAfterMs = AuthSettings.millisecondsOf(
            authConfig.passwords?.resendAfter, AuthSettings.DEFAULT_RESEND_AFTER_MS
        );
        this.resetTokensTableName = authConfig.passwords?.table ?? AuthSettings.DEFAULT_RESET_TOKENS_TABLE_NAME;

        this.verificationCodeExpiryMs = AuthSettings.millisecondsOf(
            authConfig.verification?.codeExpiry, AuthSettings.DEFAULT_VERIFICATION_CODE_EXPIRY_MS
        );
        this.verificationMaxAttempts = authConfig.verification?.maxAttempts ?? AuthSettings.DEFAULT_VERIFICATION_MAX_ATTEMPTS;
        this.verificationResendAfterMs = AuthSettings.millisecondsOf(
            authConfig.verification?.resendAfter, AuthSettings.DEFAULT_RESEND_AFTER_MS
        );
        this.verificationCodesTableName = authConfig.verification?.table ?? AuthSettings.DEFAULT_VERIFICATION_CODES_TABLE_NAME;

        this.emailChangePendingExpiryMs = AuthSettings.millisecondsOf(
            authConfig.emailChange?.pendingExpiry, AuthSettings.DEFAULT_EMAIL_CHANGE_PENDING_EXPIRY_MS
        );

        this.magicLinkExpiryMs = AuthSettings.millisecondsOf(
            authConfig.magicLinks?.linkExpiry, AuthSettings.DEFAULT_MAGIC_LINK_EXPIRY_MS
        );
        this.magicLinkResendAfterMs = AuthSettings.millisecondsOf(
            authConfig.magicLinks?.resendAfter, AuthSettings.DEFAULT_RESEND_AFTER_MS
        );
        this.magicLinksTableName = authConfig.magicLinks?.table ?? AuthSettings.DEFAULT_MAGIC_LINKS_TABLE_NAME;

        this.impersonationIsReadOnly = authConfig.impersonation?.readOnly ?? AuthSettings.DEFAULT_IMPERSONATION_IS_READ_ONLY;
        this.impersonationMaxDurationMs = AuthSettings.millisecondsOf(
            authConfig.impersonation?.maxDuration, AuthSettings.DEFAULT_IMPERSONATION_MAX_DURATION_MS
        );

        this.isMailQueued = authConfig.mail?.queued ?? AuthSettings.DEFAULT_MAIL_IS_QUEUED;
        this.mailQueueConnectionName = authConfig.mail?.connection ?? null;
        this.mailQueueName = authConfig.mail?.queue ?? null;

        this.streamRecheckIntervalMs = authConfig.streams?.recheckInterval === null
            ? null
            : AuthSettings.millisecondsOf(authConfig.streams?.recheckInterval, AuthSettings.DEFAULT_STREAM_RECHECK_INTERVAL_MS);

        this.pruneQueueConnectionName = authConfig.prune?.queueConnection ?? null;
    }

    /** The names of the three tables auth keeps its links and codes in. */
    public get tableNames(): AuthTableNames
    {
        return {
            resetTokens: this.resetTokensTableName,
            magicLinks: this.magicLinksTableName,
            verificationCodes: this.verificationCodesTableName,
        };
    }

    /** Builds the settings from an `auth.*` tree `AuthConfigValidator` has passed. */
    public static fromConfig(authConfig: AuthConfigShape): AuthSettings
    {
        return new AuthSettings(authConfig);
    }

    private static millisecondsOf(duration: unknown, defaultMilliseconds: number): number
    {
        if (duration === undefined)
        {
            return defaultMilliseconds;
        }

        return AuthValueDomain.fixedMillisecondsOf(duration) ?? defaultMilliseconds;
    }
}
