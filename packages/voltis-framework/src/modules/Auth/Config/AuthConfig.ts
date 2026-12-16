import type { Duration } from "#voltis/modules/DateTime/Duration";

/**
 * Shape of the `auth.*` config tree, declared in an app's
 * `config/auth.ts`. Only `pages` is required. Every other setting is
 * optional, and a named default on `AuthSettings` is what an app gets
 * without it.
 */
export type AuthConfigShape = {
    /** The addresses of the app's own auth pages. */
    readonly pages: AuthPagesConfig;

    readonly passwords?: AuthPasswordsConfig;

    readonly verification?: AuthVerificationConfig;

    readonly emailChange?: AuthEmailChangeConfig;

    readonly magicLinks?: AuthMagicLinksConfig;

    readonly impersonation?: AuthImpersonationConfig;

    readonly mail?: AuthMailConfig;

    readonly streams?: AuthStreamsConfig;

    readonly prune?: AuthPruneConfig;
};

/**
 * The addresses of the app's auth pages. The framework sends a browser
 * to one of them, or puts one in an email. Each is a path inside the
 * app, such as `/sign-in`, never a full URL.
 */
export type AuthPagesConfig = {
    /**
     * Where a visitor who is not signed in is sent when they open a page
     * that needs a signed-in user.
     */
    readonly signIn: string;

    /**
     * Where a signed-in user is sent when they open a page that is only
     * for visitors who are not signed in.
     */
    readonly home: string;

    /**
     * Where a signed-in user whose address is not verified is sent when
     * they open a page that needs a verified address.
     */
    readonly verifyEmail: string;

    /** The page the link in a password reset email opens. */
    readonly resetPassword: string;

    /** The page the link in a first-password email opens. */
    readonly setPassword: string;

    /** The page the link in a magic sign-in email opens. */
    readonly magicLink: string;
};

export type AuthPasswordsConfig = {
    /** How long a reset link works for. */
    readonly linkExpiry?: Duration;

    /** How long a first-password link works for. */
    readonly firstPasswordLinkExpiry?: Duration;

    /** A new reset link is not sent to a user within this long of the last one. */
    readonly resendAfter?: Duration;

    /** The table reset links are kept in. */
    readonly table?: string;
};

export type AuthVerificationConfig = {
    /** How long a verification code works for. */
    readonly codeExpiry?: Duration;

    /** How many wrong tries a code is given before it stops working. */
    readonly maxAttempts?: number;

    /** A new code is not sent to a user within this long of the last one. */
    readonly resendAfter?: Duration;

    /** The table verification codes are kept in. */
    readonly table?: string;
};

export type AuthEmailChangeConfig = {
    /**
     * How long a change of email address a user asked for is kept while
     * it waits to be confirmed, counted from when its newest code was
     * asked for. Its code works for `verification.codeExpiry`, which
     * this must not be shorter than.
     */
    readonly pendingExpiry?: Duration;
};

export type AuthMagicLinksConfig = {
    /** How long a magic sign-in link works for. */
    readonly linkExpiry?: Duration;

    /** A new magic link is not sent to a user within this long of the last one. */
    readonly resendAfter?: Duration;

    /** The table magic links are kept in. */
    readonly table?: string;
};

export type AuthImpersonationConfig = {
    /**
     * `true` refuses every request that would change something while
     * signed in as another user, unless its route allows it.
     */
    readonly readOnly?: boolean;

    /** How long signing in as another user lasts before it ends by itself. */
    readonly maxDuration?: Duration;
};

export type AuthMailConfig = {
    /**
     * `true` sends each auth mail through the queue. `false` sends it in
     * the request, with no job.
     */
    readonly queued?: boolean;

    /**
     * The queue connection the mail's job is stored on, or `null` for
     * `config/queue.ts`'s default.
     */
    readonly connection?: string | null;

    /** The queue the mail's job is put on, or `null` for `config/queue.ts`'s default. */
    readonly queue?: string | null;
};

export type AuthStreamsConfig = {
    /** How often the sessions of open streams are checked. `null` turns the check off. */
    readonly recheckInterval?: Duration | null;
};

export type AuthPruneConfig = {
    /**
     * The queue connection the hourly prune of expired links and codes is
     * scheduled on, or `null` for the default one.
     */
    readonly queueConnection?: string | null;
};
