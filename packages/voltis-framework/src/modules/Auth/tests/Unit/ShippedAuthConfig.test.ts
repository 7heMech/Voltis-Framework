import { describe, expect, test } from "bun:test";

import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { ShippedConfigFile } from "@voltis/modules/Testing/Internal/Config/ShippedConfigFile";

/**
 * Drift guard over the real shipped file a new app starts from: the
 * create-voltis template's `config/auth.ts` writes every setting out, at
 * the value an app gets without it. The Auth framework module has no
 * `config()` hook, so each default is a named constant on
 * `AuthSettings`, and this file holds the two in step, read from the
 * file's text, since a config file calls `env()` and imports the app's
 * own pages file, neither of which loads outside a booted app.
 *
 * The example app's values are its own:
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds its file to
 * naming every setting the template's names.
 */

const TEMPLATE_AUTH_CONFIG = ShippedConfigFile.shippedBy(ShippedConfigFile.TEMPLATE_PATH, "auth.ts");

const EXAMPLE_APP_AUTH_CONFIG = ShippedConfigFile.shippedBy(ShippedConfigFile.EXAMPLE_APP_PATH, "auth.ts");

const DURATION_FACTORIES: Readonly<Record<string, (amount: number) => Duration>> = {
    Seconds: (amount) => Duration.ofSeconds(amount),
    Minutes: (amount) => Duration.ofMinutes(amount),
    Hours: (amount) => Duration.ofHours(amount),
    Days: (amount) => Duration.ofDays(amount),
};

/** Every setting `AuthConfigShape` declares, block by block, as a config file's dotted names. */
const EVERY_AUTH_SETTING: readonly string[] = [
    "pages",
    "pages.signIn",
    "pages.home",
    "pages.verifyEmail",
    "pages.resetPassword",
    "pages.setPassword",
    "pages.magicLink",
    "passwords",
    "passwords.linkExpiry",
    "passwords.firstPasswordLinkExpiry",
    "passwords.resendAfter",
    "passwords.table",
    "verification",
    "verification.codeExpiry",
    "verification.maxAttempts",
    "verification.resendAfter",
    "verification.table",
    "emailChange",
    "emailChange.pendingExpiry",
    "magicLinks",
    "magicLinks.linkExpiry",
    "magicLinks.resendAfter",
    "magicLinks.table",
    "impersonation",
    "impersonation.readOnly",
    "impersonation.maxDuration",
    "mail",
    "mail.queued",
    "mail.connection",
    "mail.queue",
    "streams",
    "streams.recheckInterval",
    "prune",
    "prune.queueConnection",
];

/**
 * The lines of the top-level block `blockName: { … }`, so a setting
 * several blocks have, such as `table`, is read from the block meant.
 */
function blockOf(configText: string, blockName: string): string
{
    const block = new RegExp(`\\n {4}${blockName}: \\{\\n([\\s\\S]*?)\\n {4}\\},\\n`, "u").exec(configText);

    if (block?.[1] === undefined)
    {
        throw new Error(`The shipped config/auth.ts has no top-level '${blockName}' block.`);
    }

    return `\n${block[1]}\n`;
}

/** The text written after `<settingName>: ` on its own line, up to its trailing comma. */
function writtenValueOf(blockText: string, settingName: string): string
{
    const settingLine = new RegExp(`\\n\\s+${settingName}: ([^\\n]+),\\n`, "u").exec(blockText);

    if (settingLine?.[1] === undefined)
    {
        throw new Error(`The shipped config/auth.ts writes no '${settingName}' setting on a line of its own.`);
    }

    return settingLine[1];
}

/** A setting written as `Duration.of<Unit>(<amount>)`, as milliseconds. */
function millisecondsWrittenFor(blockText: string, settingName: string): number
{
    const durationCall = /^Duration\.of(\w+)\((\d+)\)$/u.exec(writtenValueOf(blockText, settingName));
    const factory = durationCall?.[1] === undefined ? undefined : DURATION_FACTORIES[durationCall[1]];

    if (durationCall?.[2] === undefined || factory === undefined)
    {
        throw new Error(`'${settingName}' is not written as a Duration in one unit.`);
    }

    return factory(Number(durationCall[2])).toMilliseconds();
}

describe("the template's config/auth.ts", () =>
{
    const templateText = TEMPLATE_AUTH_CONFIG.text;
    const defaults = AuthSettings.fromConfig({
        pages: { signIn: "/", home: "/", verifyEmail: "/", resetPassword: "/", setPassword: "/", magicLink: "/" },
    });

    test("names every setting the Auth module reads, so a new app sees each one it can change", () =>
    {
        expect(TEMPLATE_AUTH_CONFIG.settingNames()).toEqual(EVERY_AUTH_SETTING);
    });

    test("writes each link's life and each wait between emails out at its default", () =>
    {
        const passwords = blockOf(templateText, "passwords");
        const magicLinks = blockOf(templateText, "magicLinks");

        expect(millisecondsWrittenFor(passwords, "linkExpiry")).toBe(defaults.resetLinkExpiryMs);
        expect(millisecondsWrittenFor(passwords, "firstPasswordLinkExpiry")).toBe(defaults.firstPasswordLinkExpiryMs);
        expect(millisecondsWrittenFor(passwords, "resendAfter")).toBe(defaults.resetLinkResendAfterMs);
        expect(millisecondsWrittenFor(magicLinks, "linkExpiry")).toBe(defaults.magicLinkExpiryMs);
        expect(millisecondsWrittenFor(magicLinks, "resendAfter")).toBe(defaults.magicLinkResendAfterMs);
    });

    test("writes the verification code's life, its wrong tries, its wait and the change of address's wait out at their defaults", () =>
    {
        const verification = blockOf(templateText, "verification");

        expect(millisecondsWrittenFor(verification, "codeExpiry")).toBe(defaults.verificationCodeExpiryMs);
        expect(Number(writtenValueOf(verification, "maxAttempts"))).toBe(defaults.verificationMaxAttempts);
        expect(millisecondsWrittenFor(verification, "resendAfter")).toBe(defaults.verificationResendAfterMs);
        expect(millisecondsWrittenFor(blockOf(templateText, "emailChange"), "pendingExpiry")).toBe(defaults.emailChangePendingExpiryMs);
    });

    test("writes each of the three tables' names out at its default", () =>
    {
        expect(writtenValueOf(blockOf(templateText, "passwords"), "table")).toBe(`'${defaults.tableNames.resetTokens}'`);
        expect(writtenValueOf(blockOf(templateText, "verification"), "table")).toBe(`'${defaults.tableNames.verificationCodes}'`);
        expect(writtenValueOf(blockOf(templateText, "magicLinks"), "table")).toBe(`'${defaults.tableNames.magicLinks}'`);
    });

    test("ships the safe choice of each switch: signing in as another user is read-only, and auth mail goes through the queue", () =>
    {
        const impersonation = blockOf(templateText, "impersonation");

        expect(writtenValueOf(impersonation, "readOnly")).toBe("true");
        expect(defaults.impersonationIsReadOnly).toBe(true);
        expect(millisecondsWrittenFor(impersonation, "maxDuration")).toBe(defaults.impersonationMaxDurationMs);
        expect(writtenValueOf(blockOf(templateText, "mail"), "queued")).toBe("true");
        expect(defaults.isMailQueued).toBe(true);
    });

    test("leaves every queue setting at null, the queue's own default, as an app gets with it left out", () =>
    {
        const mail = blockOf(templateText, "mail");

        expect(writtenValueOf(mail, "connection")).toBe("null");
        expect(writtenValueOf(mail, "queue")).toBe("null");
        expect(writtenValueOf(blockOf(templateText, "prune"), "queueConnection")).toBe("null");
        expect([defaults.mailQueueConnectionName, defaults.mailQueueName, defaults.pruneQueueConnectionName]).toEqual([null, null, null]);
    });

    test("writes the open streams' recheck out at its default, so a signed-out user's stream is closed", () =>
    {
        expect(millisecondsWrittenFor(blockOf(templateText, "streams"), "recheckInterval")).toBe(AuthSettings.DEFAULT_STREAM_RECHECK_INTERVAL_MS);
        expect(defaults.streamRecheckIntervalMs).toBe(AuthSettings.DEFAULT_STREAM_RECHECK_INTERVAL_MS);
    });

    test("imports voltis/auth for its type alone, so loading the config loads none of the Auth module", () =>
    {
        const authImports = [...templateText.matchAll(/^import (.+) from 'voltis\/auth';$/gmu)].map((line) => line[1] ?? "");

        expect(authImports).toEqual(["type { AuthConfigShape }"]);
    });
});

describe("the shipped config/auth.ts files and the rest of the shipped config", () =>
{
    test("config/auth.ts is among the template's files the shipped-settings guard walks, so the example app is held to naming every setting", () =>
    {
        expect(ShippedConfigFile.fileNamesShippedBy(ShippedConfigFile.TEMPLATE_PATH)).toContain("auth.ts");
        expect(EXAMPLE_APP_AUTH_CONFIG.missingSettingNames(TEMPLATE_AUTH_CONFIG.settingNames())).toEqual([]);
    });
});
