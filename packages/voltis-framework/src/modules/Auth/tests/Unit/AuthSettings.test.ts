import { describe, expect, test } from "bun:test";

import { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";
import { Duration } from "#voltis/modules/DateTime/Duration";

/**
 * `AuthSettings.fromConfig()`, which turns the `auth.*` tree into the
 * values the module runs on. The Auth framework module has no `config()`
 * hook, so a default is a named constant applied where the setting is
 * read: an app that leaves a setting out must get exactly that constant,
 * and an app that writes one must get its own value, as milliseconds for
 * a length of time. A setting read from the wrong key, or a default
 * applied to a value that was written, would change how long a link
 * works without any error.
 */

const PAGES: AuthConfigShape["pages"] = {
    signIn: "/sign-in",
    home: "/",
    verifyEmail: "/verify-email",
    resetPassword: "/reset-password",
    setPassword: "/set-password",
    magicLink: "/sign-in/link",
};

/** The settings an app gets with `config/auth.ts` naming its pages and nothing else. */
const DEFAULTS: AuthSettings = AuthSettings.fromConfig({ pages: PAGES });

/** A tree that writes every setting out at a value unlike its default, so a default applied in its place shows. */
const EVERY_SETTING_WRITTEN: AuthConfigShape = {
    pages: PAGES,
    passwords: {
        linkExpiry: Duration.ofMinutes(11),
        firstPasswordLinkExpiry: Duration.ofHours(25),
        resendAfter: Duration.ofMinutes(3),
        table: "app_reset_tokens",
    },
    verification: {
        codeExpiry: Duration.ofMinutes(16),
        maxAttempts: 7,
        resendAfter: Duration.ofMinutes(4),
        table: "app_codes",
    },
    emailChange: {
        pendingExpiry: Duration.ofDays(3),
    },
    magicLinks: {
        linkExpiry: Duration.ofMinutes(6),
        resendAfter: Duration.ofMinutes(5),
        table: "app_magic_links",
    },
    impersonation: {
        readOnly: false,
        maxDuration: Duration.ofMinutes(90),
    },
    mail: {
        queued: false,
        connection: "auth-mail-connection",
        queue: "auth-mail",
    },
    streams: {
        recheckInterval: Duration.ofSeconds(45),
    },
    prune: {
        queueConnection: "auth-prune-connection",
    },
};

const MINUTE_MS = 60 * 1000;

describe("AuthSettings.fromConfig — each default, applied where a setting is left out", () =>
{
    test.each([
        ["a reset link works for ten minutes", DEFAULTS.resetLinkExpiryMs, AuthSettings.DEFAULT_RESET_LINK_EXPIRY_MS, 10 * MINUTE_MS],
        ["a first-password link works for a day", DEFAULTS.firstPasswordLinkExpiryMs, AuthSettings.DEFAULT_FIRST_PASSWORD_LINK_EXPIRY_MS, 24 * 60 * MINUTE_MS],
        ["a new reset link waits two minutes", DEFAULTS.resetLinkResendAfterMs, AuthSettings.DEFAULT_RESEND_AFTER_MS, 2 * MINUTE_MS],
        ["a verification code works for fifteen minutes", DEFAULTS.verificationCodeExpiryMs, AuthSettings.DEFAULT_VERIFICATION_CODE_EXPIRY_MS, 15 * MINUTE_MS],
        ["a code allows five wrong tries", DEFAULTS.verificationMaxAttempts, AuthSettings.DEFAULT_VERIFICATION_MAX_ATTEMPTS, 5],
        ["a new code waits two minutes", DEFAULTS.verificationResendAfterMs, AuthSettings.DEFAULT_RESEND_AFTER_MS, 2 * MINUTE_MS],
        ["a change of address waits two days", DEFAULTS.emailChangePendingExpiryMs, AuthSettings.DEFAULT_EMAIL_CHANGE_PENDING_EXPIRY_MS, 2 * 24 * 60 * MINUTE_MS],
        ["a magic link works for five minutes", DEFAULTS.magicLinkExpiryMs, AuthSettings.DEFAULT_MAGIC_LINK_EXPIRY_MS, 5 * MINUTE_MS],
        ["a new magic link waits two minutes", DEFAULTS.magicLinkResendAfterMs, AuthSettings.DEFAULT_RESEND_AFTER_MS, 2 * MINUTE_MS],
        ["signing in as another user lasts an hour", DEFAULTS.impersonationMaxDurationMs, AuthSettings.DEFAULT_IMPERSONATION_MAX_DURATION_MS, 60 * MINUTE_MS],
        ["open streams are rechecked every thirty seconds", DEFAULTS.streamRecheckIntervalMs, AuthSettings.DEFAULT_STREAM_RECHECK_INTERVAL_MS, 30 * 1000],
    ] as const)("%s", (_label, read, namedDefault, expected) =>
    {
        expect(read).toBe(namedDefault);
        expect(namedDefault).toBe(expected);
    });

    test("signing in as another user is read-only, and auth mail is queued, unless an app says otherwise: the safe choice of each", () =>
    {
        expect(DEFAULTS.impersonationIsReadOnly).toBe(true);
        expect(DEFAULTS.isMailQueued).toBe(true);
        expect([AuthSettings.DEFAULT_IMPERSONATION_IS_READ_ONLY, AuthSettings.DEFAULT_MAIL_IS_QUEUED]).toEqual([true, true]);
    });

    test("the three tables take their default names, and the queue settings take the queue's own defaults, written as null", () =>
    {
        expect(DEFAULTS.tableNames).toEqual({
            resetTokens: "reset_tokens",
            magicLinks: "magic_login_links",
            verificationCodes: "email_verification_codes",
        });
        expect([DEFAULTS.mailQueueConnectionName, DEFAULTS.mailQueueName, DEFAULTS.pruneQueueConnectionName]).toEqual([null, null, null]);
    });

    test("a block written with none of its settings takes every default, as a block left out does", () =>
    {
        const emptyBlocks = AuthSettings.fromConfig({
            pages: PAGES,
            passwords: {},
            verification: {},
            emailChange: {},
            magicLinks: {},
            impersonation: {},
            mail: {},
            streams: {},
            prune: {},
        });

        expect(emptyBlocks).toEqual(DEFAULTS);
    });
});

describe("AuthSettings.fromConfig — each setting an app writes, read from its own key", () =>
{
    const written = AuthSettings.fromConfig(EVERY_SETTING_WRITTEN);

    test("every length of time is read as milliseconds from the key that names it", () =>
    {
        expect({
            resetLinkExpiryMs: written.resetLinkExpiryMs,
            firstPasswordLinkExpiryMs: written.firstPasswordLinkExpiryMs,
            resetLinkResendAfterMs: written.resetLinkResendAfterMs,
            verificationCodeExpiryMs: written.verificationCodeExpiryMs,
            verificationResendAfterMs: written.verificationResendAfterMs,
            emailChangePendingExpiryMs: written.emailChangePendingExpiryMs,
            magicLinkExpiryMs: written.magicLinkExpiryMs,
            magicLinkResendAfterMs: written.magicLinkResendAfterMs,
            impersonationMaxDurationMs: written.impersonationMaxDurationMs,
            streamRecheckIntervalMs: written.streamRecheckIntervalMs,
        }).toEqual({
            resetLinkExpiryMs: 11 * MINUTE_MS,
            firstPasswordLinkExpiryMs: 25 * 60 * MINUTE_MS,
            resetLinkResendAfterMs: 3 * MINUTE_MS,
            verificationCodeExpiryMs: 16 * MINUTE_MS,
            verificationResendAfterMs: 4 * MINUTE_MS,
            emailChangePendingExpiryMs: 3 * 24 * 60 * MINUTE_MS,
            magicLinkExpiryMs: 6 * MINUTE_MS,
            magicLinkResendAfterMs: 5 * MINUTE_MS,
            impersonationMaxDurationMs: 90 * MINUTE_MS,
            streamRecheckIntervalMs: 45 * 1000,
        });
    });

    test("the count of wrong tries, the two switches and the three table names are read as written", () =>
    {
        expect(written.verificationMaxAttempts).toBe(7);
        expect(written.impersonationIsReadOnly).toBe(false);
        expect(written.isMailQueued).toBe(false);
        expect(written.tableNames).toEqual({ resetTokens: "app_reset_tokens", magicLinks: "app_magic_links", verificationCodes: "app_codes" });
    });

    test("the queue connection and queue of auth mail, and the prune's connection, are each read from their own key", () =>
    {
        expect(written.mailQueueConnectionName).toBe("auth-mail-connection");
        expect(written.mailQueueName).toBe("auth-mail");
        expect(written.pruneQueueConnectionName).toBe("auth-prune-connection");
    });

    test("a recheck interval written as null turns the recheck off, where leaving it out keeps the default", () =>
    {
        const recheckOff = AuthSettings.fromConfig({ pages: PAGES, streams: { recheckInterval: null } });

        expect(recheckOff.streamRecheckIntervalMs).toBeNull();
        expect(DEFAULTS.streamRecheckIntervalMs).not.toBeNull();
    });

    test("false is kept as false and never replaced by the default true, for both switches", () =>
    {
        const bothOff = AuthSettings.fromConfig({ pages: PAGES, impersonation: { readOnly: false }, mail: { queued: false } });

        expect([bothOff.impersonationIsReadOnly, bothOff.isMailQueued]).toEqual([false, false]);
    });
});

describe("AuthSettings.fromConfig — the pages", () =>
{
    test("the six pages are copied by name into an object of their own, so a key beside them is not carried", () =>
    {
        const pagesWithExtra = { ...PAGES, admin: "/admin" } as AuthConfigShape["pages"];
        const settings = AuthSettings.fromConfig({ pages: pagesWithExtra });

        expect(settings.pages).toEqual(PAGES);
        expect(settings.pages).not.toBe(pagesWithExtra);
        expect(Object.keys(settings.pages)).toEqual(["signIn", "home", "verifyEmail", "resetPassword", "setPassword", "magicLink"]);
    });
});
