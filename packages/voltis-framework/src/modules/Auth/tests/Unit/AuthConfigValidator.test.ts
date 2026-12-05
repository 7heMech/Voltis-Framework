import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import type { AuthConfigShape } from "@voltis/modules/Auth/Config/AuthConfig";
import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthConfigValidator } from "@voltis/modules/Auth/Internal/AuthConfigValidator";
import { LocalPathRule } from "@voltis/modules/Auth/Internal/LocalPathRule";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The check `config/auth.ts` passes at boot. A mistake there must stop
 * the boot with `AuthConfigInvalidError` naming the exact key, because
 * otherwise it surfaces later as a redirect to another site, a link
 * that never expires, or a table name spliced into the install's SQL.
 * Each setting is driven key by key through the values its type allows
 * but its use cannot carry, and every refusal is checked for naming its
 * key and for repeating none of the value it refused, since a config
 * value can be a secret an operator pasted in the wrong place.
 */

/** The moment the clock is frozen at, so the latest storable end of a duration is the same in every run. */
const FROZEN_AT: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

/** Text a refusal must never repeat: it is written into every refused text value below. */
const SENTINEL = "SENTINEL_VALUE_7Q";

const PAGES: Readonly<Record<string, string>> = {
    signIn: "/sign-in",
    home: "/",
    verifyEmail: "/verify-email",
    resetPassword: "/reset-password",
    setPassword: "/set-password",
    magicLink: "/sign-in/link",
};

/** Every setting that is a length of time a link or a code is stored with, by its key path. */
const STORED_DURATION_KEYS: readonly string[] = [
    "passwords.linkExpiry",
    "passwords.firstPasswordLinkExpiry",
    "passwords.resendAfter",
    "verification.codeExpiry",
    "verification.resendAfter",
    "magicLinks.linkExpiry",
    "magicLinks.resendAfter",
    "emailChange.pendingExpiry",
    "impersonation.maxDuration",
];

/** Every setting that names one of auth's three tables, by its key path. */
const TABLE_NAME_KEYS: readonly string[] = ["passwords.table", "verification.table", "magicLinks.table"];

/** Every setting that names a queue connection, by its key path. */
const QUEUE_CONNECTION_KEYS: readonly string[] = ["mail.connection", "prune.queueConnection"];

/** A duration-like object from another copy of the DateTime module, read by its shape and not its class. */
function durationLike(milliseconds: unknown, hasCalendarUnits: boolean = false): object
{
    return {
        hasCalendarUnits: (): boolean => hasCalendarUnits,
        toMilliseconds: (): unknown => milliseconds,
    };
}

/**
 * The pages and `extraSettings`, each written at its key path, as an
 * app's `config/auth.ts` would hold them.
 */
function treeWith(extraSettings: Readonly<Record<string, unknown>> = {}): Record<string, unknown>
{
    const tree: Record<string, unknown> = { pages: { ...PAGES } };

    for (const [keyPath, value] of Object.entries(extraSettings))
    {
        const [blockName, settingName] = keyPath.split(".") as [string, string];
        const block = (tree[blockName] ?? {}) as Record<string, unknown>;

        block[settingName] = value;
        tree[blockName] = block;
    }

    return tree;
}

/** The longest stored length of time whose end, counted from the frozen clock, is still a storable time. */
function latestStorableLengthMs(): number
{
    return Instant.LATEST.toEpochMilliseconds() - FROZEN_AT.toEpochMilliseconds();
}

function validate(tree: unknown): void
{
    AuthConfigValidator.validate(tree as AuthConfigShape);
}

function refusalOf(tree: unknown): AuthConfigInvalidError
{
    return FailureCapture.thrown(() => validate(tree), AuthConfigInvalidError);
}

beforeEach(() =>
{
    Clock.bind(new FrozenClock(FROZEN_AT));
});

afterEach(() =>
{
    resetBoundClock();
});

describe("AuthConfigValidator — a tree it accepts", () =>
{
    test("the pages alone are a complete config: every other setting takes its default", () =>
    {
        expect(() => validate(treeWith())).not.toThrow();
    });

    test("every setting written out at its default is accepted, as the shipped config writes them", () =>
    {
        expect(() => validate(treeWith({
            "passwords.linkExpiry": Duration.ofMinutes(10),
            "passwords.firstPasswordLinkExpiry": Duration.ofHours(24),
            "passwords.resendAfter": Duration.ofMinutes(2),
            "passwords.table": "reset_tokens",
            "verification.codeExpiry": Duration.ofMinutes(15),
            "verification.maxAttempts": 5,
            "verification.resendAfter": Duration.ofMinutes(2),
            "verification.table": "email_verification_codes",
            "emailChange.pendingExpiry": Duration.ofDays(2),
            "magicLinks.linkExpiry": Duration.ofMinutes(5),
            "magicLinks.resendAfter": Duration.ofMinutes(2),
            "magicLinks.table": "magic_login_links",
            "impersonation.readOnly": true,
            "impersonation.maxDuration": Duration.ofMinutes(60),
            "mail.queued": true,
            "mail.connection": null,
            "mail.queue": null,
            "streams.recheckInterval": Duration.ofSeconds(30),
            "prune.queueConnection": null,
        }))).not.toThrow();
    });

    test("a duration from another copy of the DateTime module is read by its shape, so a bundled config file is not refused", () =>
    {
        expect(() => validate(treeWith({ "passwords.linkExpiry": durationLike(60_000) }))).not.toThrow();
    });
});

describe("AuthConfigValidator — auth.pages", () =>
{
    test.each([
        ["left out", undefined],
        ["null", null],
        ["text", "/sign-in"],
    ])("pages %s is refused as auth.pages, listing the pages it must name", (_label, pages) =>
    {
        const refusal = refusalOf({ pages: pages });

        expect(refusal.configKeyPath).toBe("auth.pages");
        expect(refusal.message).toContain("signIn, home, verifyEmail, resetPassword, setPassword, magicLink");
    });

    test.each(Object.keys(PAGES))("auth.pages.%s left out is refused by its own key, with the rule a path must keep", (pageName) =>
    {
        const pages: Record<string, string> = { ...PAGES };

        delete pages[pageName];

        const refusal = refusalOf({ pages: pages });

        expect(refusal.configKeyPath).toBe(`auth.pages.${pageName}`);
        expect(refusal.message).toContain(LocalPathRule.REQUIREMENT);
    });

    // A page is where a browser is sent: one that leads off the app is
    // an open redirect, so each form the path rule refuses is refused
    // here too, for every page.
    test.each(Object.keys(PAGES).flatMap((pageName) => [
        [pageName, `//${SENTINEL}.example`],
        [pageName, `https://${SENTINEL}.example/`],
        [pageName, `/\\${SENTINEL}.example`],
    ]))("auth.pages.%s set to %p, an address that leaves the app, is refused, and the message never repeats it", (pageName, address) =>
    {
        const refusal = refusalOf({ pages: { ...PAGES, [pageName]: address } });

        expect(refusal.configKeyPath).toBe(`auth.pages.${pageName}`);
        expect(refusal.message).not.toContain(SENTINEL);
    });
});

describe("AuthConfigValidator — the lengths of time links and codes are stored with", () =>
{
    const latestStorableMs = latestStorableLengthMs();

    test.each(STORED_DURATION_KEYS.flatMap((keyPath) => [
        [keyPath, "a number of milliseconds, not a Duration", 600_000],
        [keyPath, "text", "PT10M"],
        [keyPath, "a Duration of months, which has no fixed length", Duration.ofMonths(1)],
        [keyPath, "a Duration of years", Duration.ofYears(1)],
        [keyPath, "a Duration of zero", Duration.ZERO],
        [keyPath, "a negative Duration", Duration.ofMinutes(-5)],
        [keyPath, "a Duration whose end is past the latest storable time", Duration.ofMilliseconds(latestStorableMs + 1)],
        [keyPath, "a duration-like object whose length is a fraction", durationLike(1.5)],
        [keyPath, "a duration-like object whose length is past the safe integers", durationLike(2 ** 53)],
        [keyPath, "a duration-like object that reports calendar units", durationLike(60_000, true)],
    ] as const))("%s given %s is refused by its key, saying it must be a fixed length above zero", (keyPath, _label, value) =>
    {
        // A pending expiry shorter than the code's life is refused by a
        // rule of its own, so the code's life is shortened to keep every
        // refusal here on the duration rule.
        const refusal = refusalOf(treeWith({ "verification.codeExpiry": Duration.ofMilliseconds(1), [keyPath]: value }));

        expect(refusal.configKeyPath).toBe(`auth.${keyPath}`);
        expect(refusal.message).toContain("must be a Duration of a fixed length, so not months or years, longer than zero");
    });

    test.each([...STORED_DURATION_KEYS])("%s whose end lands on the latest storable time is accepted: the bound is the storable edge, not a taste cap", (keyPath) =>
    {
        const settings = keyPath === "verification.codeExpiry"
            ? { [keyPath]: Duration.ofMilliseconds(latestStorableMs) }
            : { "verification.codeExpiry": Duration.ofMilliseconds(1), [keyPath]: Duration.ofMilliseconds(latestStorableMs) };

        expect(() => validate(treeWith({
            ...settings,
            ...(keyPath === "verification.codeExpiry" ? { "emailChange.pendingExpiry": Duration.ofMilliseconds(latestStorableMs) } : {}),
        }))).not.toThrow();
    });

    test("one millisecond is a usable length, so the low edge is above zero and nothing more", () =>
    {
        expect(() => validate(treeWith({ "passwords.linkExpiry": Duration.ofMilliseconds(1) }))).not.toThrow();
    });
});

describe("AuthConfigValidator — auth.emailChange.pendingExpiry against a code's life", () =>
{
    test("a change kept for less time than its code works is refused, naming the setting and the one it must not be shorter than", () =>
    {
        const refusal = refusalOf(treeWith({
            "emailChange.pendingExpiry": Duration.ofMinutes(10),
            "verification.codeExpiry": Duration.ofMinutes(15),
        }));

        expect(refusal.configKeyPath).toBe("auth.emailChange.pendingExpiry");
        expect(refusal.message).toContain("must not be shorter than auth.verification.codeExpiry");
    });

    test("a change kept exactly as long as its code works is accepted", () =>
    {
        expect(() => validate(treeWith({
            "emailChange.pendingExpiry": Duration.ofMinutes(15),
            "verification.codeExpiry": Duration.ofMinutes(15),
        }))).not.toThrow();
    });

    test("an app that lengthens a code's life past the default two days, and leaves the change's at its default, is refused", () =>
    {
        const refusal = refusalOf(treeWith({ "verification.codeExpiry": Duration.ofDays(3) }));

        expect(refusal.configKeyPath).toBe("auth.emailChange.pendingExpiry");
        expect(AuthSettings.DEFAULT_EMAIL_CHANGE_PENDING_EXPIRY_MS).toBe(Duration.ofDays(2).toMilliseconds());
    });

    test("a change kept for less than the default code life of fifteen minutes is refused when the code's life is left out", () =>
    {
        expect(refusalOf(treeWith({ "emailChange.pendingExpiry": Duration.ofMinutes(14) })).configKeyPath)
            .toBe("auth.emailChange.pendingExpiry");
    });

    test("a change kept for one hour is accepted, and read back as one hour", () =>
    {
        const tree = treeWith({ "emailChange.pendingExpiry": Duration.ofHours(1) });

        validate(tree);

        expect(AuthSettings.fromConfig(tree as AuthConfigShape).emailChangePendingExpiryMs).toBe(60 * 60 * 1000);
    });
});

describe("AuthConfigValidator — auth.verification.maxAttempts", () =>
{
    test.each([
        ["zero", 0],
        ["negative", -1],
        ["a fraction", 1.5],
        ["not a number", Number.NaN],
        ["infinite", Number.POSITIVE_INFINITY],
        ["past the safe integers", 2 ** 53],
        ["text", "5"],
        ["null", null],
    ])("a count of wrong tries that is %s is refused by its key", (_label, maxAttempts) =>
    {
        const refusal = refusalOf(treeWith({ "verification.maxAttempts": maxAttempts }));

        expect(refusal.configKeyPath).toBe("auth.verification.maxAttempts");
        expect(refusal.message).toContain("must be a whole number of wrong tries, at least 1");
    });

    test.each([1, 5, Number.MAX_SAFE_INTEGER])("%p wrong tries is accepted: the bound is what can be counted, not a taste cap", (maxAttempts) =>
    {
        expect(() => validate(treeWith({ "verification.maxAttempts": maxAttempts }))).not.toThrow();
    });
});

describe("AuthConfigValidator — the table names, which the install writes into SQL", () =>
{
    test.each(TABLE_NAME_KEYS.flatMap((keyPath) => [
        [keyPath, "not text", 42],
        [keyPath, "empty", ""],
        [keyPath, "beginning with a digit", `1${SENTINEL}`],
        [keyPath, "holding a hyphen", `${SENTINEL}-links`],
        [keyPath, "holding a double quote", `${SENTINEL}"; drop table users; --`],
        [keyPath, "holding a space", `${SENTINEL} links`],
        [keyPath, "holding a schema's dot", `public.${SENTINEL}`],
        [keyPath, "holding a letter outside ASCII", `${SENTINEL}_é`],
        [keyPath, "holding a NUL", `${SENTINEL}\x00`],
    ] as const))("%s %s is refused as not a plain identifier, and the message never repeats it", (keyPath, _label, tableName) =>
    {
        const refusal = refusalOf(treeWith({ [keyPath]: tableName }));

        expect(refusal.configKeyPath).toBe(`auth.${keyPath}`);
        expect(refusal.message).toContain("must be a plain identifier");
        expect(refusal.message).not.toContain(SENTINEL);
    });

    test.each([...TABLE_NAME_KEYS])("%s of 40 bytes is refused by its length, so the index names built from it fit in what Postgres keeps", (keyPath) =>
    {
        const refusal = refusalOf(treeWith({ [keyPath]: "t".repeat(40) }));

        expect(refusal.configKeyPath).toBe(`auth.${keyPath}`);
        expect(refusal.message).toContain("must be at most 39 bytes long");
        expect(AuthConfigValidator.INDEX_NAME_SUFFIX_BYTES + 39).toBe(63);
    });

    test.each([...TABLE_NAME_KEYS])("%s of 39 bytes, the longest that leaves room for its indexes, is accepted", (keyPath) =>
    {
        expect(() => validate(treeWith({ [keyPath]: "t".repeat(39) }))).not.toThrow();
    });

    test("two settings naming one table are refused, naming both, so one kind of link is never read as another", () =>
    {
        const refusal = refusalOf(treeWith({ "passwords.table": "auth_links", "magicLinks.table": "auth_links" }));

        expect(refusal.configKeyPath).toBe("auth.magicLinks.table");
        expect(refusal.message).toContain("names the same table as auth.passwords.table");
    });

    test("names that differ only in letter case are one table, as Postgres folds an unquoted name, and are refused", () =>
    {
        expect(refusalOf(treeWith({ "verification.table": "Reset_Tokens" })).message).toContain("names the same table as auth.passwords.table");
    });

    test("a setting that names another setting's default table is refused, though the other setting was left out", () =>
    {
        const refusal = refusalOf(treeWith({ "passwords.table": AuthSettings.DEFAULT_MAGIC_LINKS_TABLE_NAME }));

        expect(refusal.configKeyPath).toBe("auth.magicLinks.table");
    });
});

describe("AuthConfigValidator — impersonation, mail and the stream recheck", () =>
{
    test.each([
        ["impersonation.readOnly", "text", "true"],
        ["impersonation.readOnly", "a number", 1],
        ["impersonation.readOnly", "null", null],
        ["mail.queued", "text", "false"],
        ["mail.queued", "a number", 0],
        ["mail.queued", "null", null],
    ] as const)("%s given %s is refused, since only true or false says which way it goes", (keyPath, _label, value) =>
    {
        const refusal = refusalOf(treeWith({ [keyPath]: value }));

        expect(refusal.configKeyPath).toBe(`auth.${keyPath}`);
        expect(refusal.message).toContain("must be true or false.");
    });

    test.each(QUEUE_CONNECTION_KEYS.flatMap((keyPath) => [
        [keyPath, "empty", ""],
        [keyPath, "white space alone", " \t"],
        [keyPath, "a number", 7],
        [keyPath, "an object", { name: SENTINEL }],
    ] as const))("%s given %s is refused as not a connection's name", (keyPath, _label, value) =>
    {
        const refusal = refusalOf(treeWith({ [keyPath]: value }));

        expect(refusal.configKeyPath).toBe(`auth.${keyPath}`);
        expect(refusal.message).toContain("must be a queue connection's name, or null for the default one.");
        expect(refusal.message).not.toContain(SENTINEL);
    });

    test.each([...QUEUE_CONNECTION_KEYS])("%s given null takes the default connection, and any name is left for boot() to check against config/queue.ts", (keyPath) =>
    {
        expect(() => validate(treeWith({ [keyPath]: null }))).not.toThrow();
        expect(() => validate(treeWith({ [keyPath]: "no-such-connection" }))).not.toThrow();
    });

    test.each([
        ["the framework's own queue", "voltis"],
        ["empty", ""],
        ["holding white space", "auth mail"],
        ["holding a comma", "auth,mail"],
        ["holding a zero-width space", "auth\u200Bmail"],
        ["a number", 3],
    ] as const)("auth.mail.queue %s is refused, naming the framework's reserved queue in what it must be", (_label, queueName) =>
    {
        const refusal = refusalOf(treeWith({ "mail.queue": queueName }));

        expect(refusal.configKeyPath).toBe("auth.mail.queue");
        expect(refusal.message).toContain("not 'voltis', the queue the framework keeps for its own jobs.");
    });

    test("auth.mail.queue given an app's queue name, or null for the default, is accepted", () =>
    {
        expect(() => validate(treeWith({ "mail.queue": "auth-mail" }))).not.toThrow();
        expect(() => validate(treeWith({ "mail.queue": null }))).not.toThrow();
    });

    test.each([
        ["zero", Duration.ZERO],
        ["negative", Duration.ofSeconds(-1)],
        ["of months", Duration.ofMonths(1)],
        ["past what a timer can run", Duration.ofMilliseconds(2_147_483_648)],
        ["a number, not a Duration", 30_000],
    ] as const)("auth.streams.recheckInterval %s is refused, since the recheck arms a timer", (_label, interval) =>
    {
        const refusal = refusalOf(treeWith({ "streams.recheckInterval": interval }));

        expect(refusal.configKeyPath).toBe("auth.streams.recheckInterval");
        expect(refusal.message).toContain("no longer than a timer can run");
    });

    test("auth.streams.recheckInterval at the longest a timer runs is accepted, and null turns the recheck off", () =>
    {
        expect(() => validate(treeWith({ "streams.recheckInterval": Duration.ofMilliseconds(2_147_483_647) }))).not.toThrow();
        expect(() => validate(treeWith({ "streams.recheckInterval": null }))).not.toThrow();
    });
});

describe("AuthConfigValidator — the order of the checks", () =>
{
    test("a tree with a bad page and a bad duration is refused for the page, which is checked first", () =>
    {
        const refusal = refusalOf({ pages: { ...PAGES, home: "//elsewhere.example" }, passwords: { linkExpiry: Duration.ZERO } });

        expect(refusal.configKeyPath).toBe("auth.pages.home");
    });

    test("every refusal says to fix it in the app's config and reboot", () =>
    {
        expect(refusalOf(treeWith({ "mail.queued": "yes" })).message).toEndWith("Fix it in your app's config and reboot.");
    });
});
