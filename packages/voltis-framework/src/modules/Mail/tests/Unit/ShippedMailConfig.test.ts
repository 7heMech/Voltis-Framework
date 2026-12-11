import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { MailEncryption } from "#voltis/modules/Mail/Enums/MailEncryption";
import { MailSettings } from "#voltis/modules/Mail/MailSettings";

/**
 * Drift guard over the real shipped files, not a fixture: the
 * `config/mail.ts` of the create-voltis template, which a new app
 * starts from, and the example app's.
 *
 * The template writes each optional setting out at the value an app
 * gets without it. The Mail framework module has no `config()` hook, so
 * each default is a named constant on `MailSettings`, and this file
 * holds the two in step.
 *
 * Both files import `voltis/mail` for types only, and each reads its
 * environment through `env()`, which sees only what the same app's env
 * schema declares. The example app's values are its own:
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds its file to
 * naming every setting the template's names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const TEMPLATE_MAIL_CONFIG_PATH = "packages/create-voltis/template/config/mail.ts";
const TEMPLATE_ENV_SCHEMA_PATH = "packages/create-voltis/template/env.schema.ts";

const SHIPPED_MAIL_CONFIG_PATHS = [
    TEMPLATE_MAIL_CONFIG_PATH,
    "apps/example-app/config/mail.ts",
] as const;

const SHIPPED_ENV_SCHEMA_PATHS = [
    TEMPLATE_ENV_SCHEMA_PATH,
    "apps/example-app/env.schema.ts",
] as const;

/** Each shipped app's `config/mail.ts` beside the env schema `env()` reads for it. */
const SHIPPED_APPLICATIONS = [
    { configPath: SHIPPED_MAIL_CONFIG_PATHS[0], schemaPath: SHIPPED_ENV_SCHEMA_PATHS[0] },
    { configPath: SHIPPED_MAIL_CONFIG_PATHS[1], schemaPath: SHIPPED_ENV_SCHEMA_PATHS[1] },
] as const;

const DURATION_FACTORIES: Readonly<Record<string, (amount: number) => Duration>> = {
    Milliseconds: (amount) => Duration.ofMilliseconds(amount),
    Seconds: (amount) => Duration.ofSeconds(amount),
    Minutes: (amount) => Duration.ofMinutes(amount),
    Hours: (amount) => Duration.ofHours(amount),
    Days: (amount) => Duration.ofDays(amount),
};

/** What a setting written as `env<type>('NAME', fallback)` reads, and what it falls back to. */
type WrittenEnvRead = {
    readonly variableName: string;
    readonly fallback: string;
};

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/**
 * The lines of the top-level block `blockName: { … }` of the config, so
 * a setting two blocks both have, such as `connection`, is read from the
 * block that is meant.
 */
function blockOf(shippedConfig: string, blockName: string): string
{
    const block = new RegExp(`\\n {4}${blockName}: \\{\\n([\\s\\S]*?)\\n {4}\\},\\n`, "u").exec(shippedConfig);

    if (block?.[1] === undefined)
    {
        throw new Error(`The shipped config/mail.ts has no top-level '${blockName}' block.`);
    }

    return `\n${block[1]}\n`;
}

/** The text written after `<settingName>: ` on its own line, up to its trailing comma. */
function writtenValueOf(configText: string, settingName: string): string
{
    const settingLine = new RegExp(`\\n\\s+${settingName}: ([^\\n]+),\\n`, "u").exec(configText);

    if (settingLine?.[1] === undefined)
    {
        throw new Error(`The shipped config/mail.ts writes no '${settingName}' setting on a line of its own.`);
    }

    return settingLine[1];
}

function envReadWrittenFor(configText: string, settingName: string): WrittenEnvRead
{
    const envCall = /^env<[^>]+>\('([A-Z_]+)', (.+)\)$/u.exec(writtenValueOf(configText, settingName));

    if (envCall?.[1] === undefined || envCall[2] === undefined)
    {
        throw new Error(`'${settingName}' is not written as env<type>('NAME', fallback).`);
    }

    return { variableName: envCall[1], fallback: envCall[2] };
}

function millisecondsWrittenFor(configText: string, settingName: string): number
{
    const durationCall = /^Duration\.of(\w+)\((\d+)\)$/u.exec(writtenValueOf(configText, settingName));
    const factory = durationCall?.[1] === undefined ? undefined : DURATION_FACTORIES[durationCall[1]];

    if (durationCall?.[2] === undefined || factory === undefined)
    {
        throw new Error(`'${settingName}' is not written as a Duration in one unit.`);
    }

    return factory(Number(durationCall[2])).toMilliseconds();
}

/** Every `MAIL_` variable the config reads, in the order it reads them. */
function mailVariablesReadBy(shippedConfig: string): readonly string[]
{
    return [...shippedConfig.matchAll(/env<[^>]+>\('(MAIL_[A-Z_]+)'/gu)].map((match) => match[1] as string);
}

/** Every `MAIL_` variable an env schema declares, in the order it declares them. */
function mailVariablesDeclaredBy(envSchema: string): readonly string[]
{
    return [...envSchema.matchAll(/^ {4}(MAIL_[A-Z_]+):/gmu)].map((match) => match[1] as string);
}

describe("the shipped config/mail.ts", () =>
{
    test.each([...SHIPPED_MAIL_CONFIG_PATHS])("%s imports voltis/mail for types only, so loading the config loads none of the mail module", (shippedPath) =>
    {
        const mailImports = [...readShippedFile(shippedPath).matchAll(/^import (.+) from 'voltis\/mail';$/gmu)].map((line) => line[1] ?? "");

        expect(mailImports.length).toBeGreaterThan(0);
        expect(mailImports.filter((importedNames) => importedNames.startsWith("type {") === false)).toEqual([]);
    });
});

describe("the template's config/mail.ts", () =>
{
    const templateConfig = readShippedFile(TEMPLATE_MAIL_CONFIG_PATH);
    const mailersBlock = blockOf(templateConfig, "mailers");
    const queueBlock = blockOf(templateConfig, "queue");
    const historyBlock = blockOf(templateConfig, "history");

    test("declares the two mailers a fresh app has, and falls back to the one that sends nothing", () =>
    {
        expect(mailersBlock).toContain("\n        smtp: {\n");
        expect(mailersBlock).toContain("\n            driver: 'smtp',\n");
        expect(mailersBlock).toContain("\n        log: { driver: 'log' },\n");
        expect(envReadWrittenFor(templateConfig, "default")).toEqual({ variableName: "MAIL_MAILER", fallback: "'log'" });
    });

    test("writes the SMTP mailer's optional settings out at the defaults MailSettings applies when they are absent", () =>
    {
        expect(envReadWrittenFor(mailersBlock, "port")).toEqual({ variableName: "MAIL_PORT", fallback: String(MailSettings.DEFAULT_SMTP_PORT) });
        expect(envReadWrittenFor(mailersBlock, "encryption")).toEqual({ variableName: "MAIL_ENCRYPTION", fallback: `'${MailSettings.DEFAULT_ENCRYPTION}'` });
        expect(envReadWrittenFor(mailersBlock, "username")).toEqual({ variableName: "MAIL_USERNAME", fallback: "null" });
        expect(envReadWrittenFor(mailersBlock, "password")).toEqual({ variableName: "MAIL_PASSWORD", fallback: "null" });
        expect(millisecondsWrittenFor(mailersBlock, "connectTimeout")).toBe(MailSettings.DEFAULT_CONNECT_TIMEOUT_MS);
        expect(millisecondsWrittenFor(mailersBlock, "greetingTimeout")).toBe(MailSettings.DEFAULT_GREETING_TIMEOUT_MS);
        expect(millisecondsWrittenFor(mailersBlock, "idleTimeout")).toBe(MailSettings.DEFAULT_IDLE_TIMEOUT_MS);
        expect(writtenValueOf(mailersBlock, "pool")).toBe("false");
    });

    test("the defaults it writes are the ones a config with only a host gets", () =>
    {
        const defaults = MailSettings.fromConfig({ default: "smtp", mailers: { smtp: { driver: "smtp", host: "smtp.example.test" } } }, null);

        expect(defaults.mailers.get("smtp")).toEqual({
            driver: "smtp",
            host: "smtp.example.test",
            port: Number(envReadWrittenFor(mailersBlock, "port").fallback),
            username: null,
            password: null,
            encryption: MailEncryption.StartTls,
            connectTimeoutMs: millisecondsWrittenFor(mailersBlock, "connectTimeout"),
            greetingTimeoutMs: millisecondsWrittenFor(mailersBlock, "greetingTimeout"),
            idleTimeoutMs: millisecondsWrittenFor(mailersBlock, "idleTimeout"),
            isPooled: false,
        });
    });

    test("writes the queue block out at its defaults: the default connection and queue, and one attempt", () =>
    {
        const defaults = MailSettings.fromConfig({ default: "log", mailers: { log: { driver: "log" } } }, null);

        expect(writtenValueOf(queueBlock, "connection")).toBe(String(defaults.queueConnectionName));
        expect(writtenValueOf(queueBlock, "queue")).toBe(String(defaults.queueName));
        expect(Number(writtenValueOf(queueBlock, "maxAttempts"))).toBe(MailSettings.DEFAULT_QUEUED_MAX_ATTEMPTS);
    });

    test("writes the history block out at its defaults: off, on the default connection, in mail_history, kept thirty days", () =>
    {
        const defaults = MailSettings.fromConfig({ default: "log", mailers: { log: { driver: "log" } } }, null);

        expect(envReadWrittenFor(historyBlock, "enabled")).toEqual({ variableName: "MAIL_HISTORY_ENABLED", fallback: String(defaults.isHistoryEnabled) });
        expect(writtenValueOf(historyBlock, "connection")).toBe(String(defaults.historyConnectionName));
        expect(writtenValueOf(historyBlock, "table")).toBe(`'${MailSettings.DEFAULT_HISTORY_TABLE_NAME}'`);
        expect(millisecondsWrittenFor(historyBlock, "retention")).toBe(MailSettings.DEFAULT_HISTORY_RETENTION_MS);
        expect(writtenValueOf(historyBlock, "queueConnection")).toBe(String(defaults.historyPruneQueueConnectionName));
    });
});

describe("the shipped config/mail.ts and the env schemas", () =>
{
    const templateConfig = readShippedFile(TEMPLATE_MAIL_CONFIG_PATH);

    test("the template's config reads these MAIL_ variables", () =>
    {
        expect([...mailVariablesReadBy(templateConfig)].sort()).toEqual([
            "MAIL_ENCRYPTION",
            "MAIL_FROM_ADDRESS",
            "MAIL_FROM_NAME",
            "MAIL_HISTORY_ENABLED",
            "MAIL_HOST",
            "MAIL_MAILER",
            "MAIL_PASSWORD",
            "MAIL_PORT",
            "MAIL_USERNAME",
        ]);
    });

    test.each([...SHIPPED_APPLICATIONS])("the MAIL_ variables $configPath reads are exactly the ones $schemaPath declares, so env() sees every one and none is declared unread", (application) =>
    {
        const variablesRead = [...mailVariablesReadBy(readShippedFile(application.configPath))].sort();
        const variablesDeclared = [...mailVariablesDeclaredBy(readShippedFile(application.schemaPath))].sort();

        expect(variablesRead.length).toBeGreaterThan(0);
        expect(variablesDeclared).toEqual(variablesRead);
    });

    test("where the template's schema gives a variable a default, it is the fallback its config writes, so the two can never disagree about a fresh app", () =>
    {
        const envSchema = readShippedFile(TEMPLATE_ENV_SCHEMA_PATH);

        expect(envSchema).toContain("\n    MAIL_MAILER:       { type: 'string',  default: 'log', allowEmpty: false },\n");
        expect(envSchema).toContain("\n    MAIL_HISTORY_ENABLED: { type: 'boolean', default: false },\n");
        expect(envSchema).toContain(`\n        default: '${MailSettings.DEFAULT_ENCRYPTION}',\n`);

        expect(envReadWrittenFor(templateConfig, "default").fallback).toBe("'log'");
        expect(envReadWrittenFor(blockOf(templateConfig, "history"), "enabled").fallback).toBe("false");
    });

    test("MAIL_ENCRYPTION admits exactly the encryptions the module has", () =>
    {
        const encryptionsTheModuleHas = Object.values(MailEncryption).map((encryption) => `'${encryption}'`).join(", ");

        for (const schemaPath of SHIPPED_ENV_SCHEMA_PATHS)
        {
            expect(readShippedFile(schemaPath)).toContain(`\n        values: [${encryptionsTheModuleHas}] as const,\n`);
        }
    });

    test("a mail server's host, login and the sender may not be set blank, so a blank never stands for none", () =>
    {
        for (const schemaPath of SHIPPED_ENV_SCHEMA_PATHS)
        {
            const envSchema = readShippedFile(schemaPath);

            for (const variableName of ["MAIL_HOST", "MAIL_USERNAME", "MAIL_PASSWORD", "MAIL_FROM_ADDRESS", "MAIL_FROM_NAME"])
            {
                expect(envSchema).toMatch(new RegExp(`\\n {4}${variableName}: +\\{ type: 'string', +optional: true, allowEmpty: false \\},\\n`, "u"));
            }
        }
    });

    // A blank MAIL_MAILER passed the environment check as "", and failed
    // later as a default naming no mailer, while every other MAIL_* value
    // failed at the check, naming the variable.
    test("MAIL_MAILER may not be set blank either, so a blank fails the environment check naming the variable, and unset means the schema's default", () =>
    {
        for (const schemaPath of SHIPPED_ENV_SCHEMA_PATHS)
        {
            expect(readShippedFile(schemaPath)).toMatch(/\n {4}MAIL_MAILER: +\{ type: 'string', +default: '[a-z]+', allowEmpty: false \},\n/u);
        }
    });
});
