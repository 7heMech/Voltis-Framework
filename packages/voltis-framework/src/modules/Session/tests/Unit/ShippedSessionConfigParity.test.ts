import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { SessionSettings } from "@voltis/modules/Session/SessionSettings";

/**
 * Drift guard over the real shipped files: `config/session.ts` is kept
 * byte-identical between the create-voltis template and the example
 * app, and writes every setting out at the value an app gets without it.
 * The Session framework module has no `config()` hook, so each default
 * is a named constant on `SessionSettings`, and this file holds the two
 * in step.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const SHIPPED_SESSION_CONFIG_PATHS = [
    "packages/create-voltis/template/config/session.ts",
    "apps/example-app/config/session.ts",
] as const;

const DURATION_FACTORIES: Readonly<Record<string, (amount: number) => Duration>> = {
    Seconds: (amount) => Duration.ofSeconds(amount),
    Minutes: (amount) => Duration.ofMinutes(amount),
    Days: (amount) => Duration.ofDays(amount),
};

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/** The text written after `<settingName>: ` on its own line, up to its trailing comma. */
function writtenValueOf(shippedConfig: string, settingName: string): string
{
    const settingLine = new RegExp(`\\n\\s+${settingName}: ([^\\n]+),\\n`, "u").exec(shippedConfig);

    if (settingLine?.[1] === undefined)
    {
        throw new Error(`The shipped config/session.ts writes no '${settingName}' setting on a line of its own.`);
    }

    return settingLine[1];
}

/** A list of names as the shipped config writes it: single-quoted, on one line. */
function listWrittenFor(names: readonly string[]): string
{
    return `[${names.map((name) => `'${name}'`).join(", ")}]`;
}

function millisecondsWrittenFor(shippedConfig: string, settingName: string): number
{
    const durationCall = /^Duration\.of(\w+)\((\d+)\)$/u.exec(writtenValueOf(shippedConfig, settingName));
    const factory = durationCall?.[1] === undefined ? undefined : DURATION_FACTORIES[durationCall[1]];

    if (durationCall?.[2] === undefined || factory === undefined)
    {
        throw new Error(`'${settingName}' is not written as a Duration in one unit.`);
    }

    return factory(Number(durationCall[2])).toMilliseconds();
}

describe("the shipped config/session.ts", () =>
{
    const templateConfig = readShippedFile(SHIPPED_SESSION_CONFIG_PATHS[0]);
    const exampleConfig = readShippedFile(SHIPPED_SESSION_CONFIG_PATHS[1]);
    const defaults = SessionSettings.fromConfig({ driver: "database", cookie: { name: "user_session" } });

    test("is byte-identical in the template and the example app", () =>
    {
        expect(exampleConfig).toBe(templateConfig);
    });

    test("writes every duration out at its default", () =>
    {
        expect(millisecondsWrittenFor(templateConfig, "idleTimeout")).toBe(defaults.idleTimeoutMs);
        expect(millisecondsWrittenFor(templateConfig, "absoluteTimeout")).toBe(defaults.absoluteTimeoutMs);
        expect(millisecondsWrittenFor(templateConfig, "activityRenewalInterval")).toBe(defaults.activityRenewalIntervalMs);
        expect(millisecondsWrittenFor(templateConfig, "lease")).toBe(defaults.lockLeaseMs);
        expect(millisecondsWrittenFor(templateConfig, "wait")).toBe(defaults.lockWaitMs);
    });

    test("writes every other setting out at its default", () =>
    {
        expect(writtenValueOf(templateConfig, "enabled")).toBe(String(defaults.isEnabled));
        expect(writtenValueOf(templateConfig, "driver")).toBe("'database'");
        expect(writtenValueOf(templateConfig, "connection")).toBe("null");
        expect(writtenValueOf(templateConfig, "table")).toBe(`'${SessionSettings.DEFAULT_TABLE_NAME}'`);
        expect(writtenValueOf(templateConfig, "userIdType")).toBe(`'${defaults.userIdType}'`);
        expect(writtenValueOf(templateConfig, "path")).toBe(`'${SessionSettings.DEFAULT_COOKIE_PATH}'`);
        expect(writtenValueOf(templateConfig, "domain")).toBe("null");
        expect(writtenValueOf(templateConfig, "secure")).toBe(`'${defaults.cookieSecure}'`);
        expect(writtenValueOf(templateConfig, "sameSite")).toBe(`'${defaults.cookieSameSite}'`);
        expect(writtenValueOf(templateConfig, "expireOnClose")).toBe(String(defaults.cookieExpiresOnClose));
        expect(writtenValueOf(templateConfig, "neverFlashContaining")).toBe(listWrittenFor(SessionSettings.DEFAULT_NEVER_FLASHED_INPUT_NAME_PARTS));
        expect(writtenValueOf(templateConfig, "neverFlash")).toBe(listWrittenFor(SessionSettings.DEFAULT_NEVER_FLASHED_INPUT_NAMES));
        expect(writtenValueOf(templateConfig, "queueConnection")).toBe("null");
    });

    test("names the cookie user_session, which says nothing of the framework behind the app", () =>
    {
        expect(writtenValueOf(templateConfig, "name")).toBe("'user_session'");
    });
});
