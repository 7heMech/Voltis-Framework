import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath, relative as relativePath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * No test fixture's mail config reads the environment.
 *
 * A fixture app's `config/mail.ts` decides where its mail goes. One that
 * read `env()` would take its mailer from whatever environment the test
 * runs in, and a developer's own `.env` can hold the login of a real mail
 * provider. So a fixture names its mailers itself (the shared `log`
 * default, or a local test server's address), and this scan fails the
 * suite when one does not.
 *
 * A composed fixture's mail config can also be an override file with a
 * name of its own (`overrides/mail-log-with-shop-sender.ts`), which the
 * composer writes to the app's `config/mail.ts`. The scan reads every
 * override file whose header names `config/mail.ts` as where it is
 * written, or that exports `mailConfig`, beside every file at
 * `config/mail.ts` itself.
 */

const PACKAGE_ROOT_PATH: string = fileURLToPath(new URL("../../../../../", import.meta.url));

/** Every tree of committed fixture apps: each module's own, and the feature tier's. */
const FIXTURE_ROOT_PATTERNS: readonly string[] = ["src/modules/*/tests/fixtures", "tests/Feature/fixtures"];

/** A call of `env()`, typed or not, or a direct read of the process environment. */
const ENVIRONMENT_READ_PATTERN: RegExp = /\benv\s*(?:<[^>]*>)?\s*\(|process\.env|Bun\.env/;

/** The header line of an override file the composer writes to the app's `config/mail.ts`. */
const MAIL_CONFIG_OVERRIDE_HEADER_PATTERN: RegExp = /^\/\/ Composed over `[^`]+` as `config\/mail\.ts`/;

/** An export of `mailConfig`, declared in the file or passed on from another. */
const MAIL_CONFIG_EXPORT_PATTERN: RegExp = /\bexport\s+(?:(?:const|let|var)\s+mailConfig\b|\{[^}]*\bmailConfig\b[^}]*\})/;

const GLOB_SCAN_OPTIONS = { onlyFiles: true, dot: false, followSymlinks: false } as const;

const temporaryRootPaths: string[] = [];

/** The files `pattern` matches under `packageRootPath`, as absolute paths. */
function filesMatching(packageRootPath: string, pattern: string): readonly string[]
{
    return [...new Bun.Glob(pattern).scanSync({ cwd: packageRootPath, ...GLOB_SCAN_OPTIONS })]
        .map((matchedPath) => joinPath(packageRootPath, matchedPath));
}

/** Whether an override file is a mail config: its header says it is written to `config/mail.ts`, or it exports `mailConfig`. */
function isMailConfigOverride(overrideFilePath: string): boolean
{
    const source = readFileSync(overrideFilePath, "utf-8");

    return MAIL_CONFIG_OVERRIDE_HEADER_PATTERN.test(source) || MAIL_CONFIG_EXPORT_PATTERN.test(source);
}

/**
 * Every mail config under the fixture trees of `packageRootPath`, as
 * absolute paths: each `config/mail.ts`, and each override file that is
 * one under another name.
 */
function mailConfigFilesUnder(packageRootPath: string): readonly string[]
{
    const mailConfigFiles = new Set<string>();

    for (const fixtureRootPattern of FIXTURE_ROOT_PATTERNS)
    {
        for (const mailConfigFile of filesMatching(packageRootPath, `${fixtureRootPattern}/**/config/mail.ts`))
        {
            mailConfigFiles.add(mailConfigFile);
        }

        for (const overrideFile of filesMatching(packageRootPath, `${fixtureRootPattern}/**/overrides/**/*.ts`))
        {
            if (isMailConfigOverride(overrideFile))
            {
                mailConfigFiles.add(overrideFile);
            }
        }
    }

    return [...mailConfigFiles].sort();
}

/** The files among `mailConfigFiles` that read the environment, relative to `packageRootPath`. */
function filesReadingTheEnvironment(mailConfigFiles: readonly string[], packageRootPath: string): readonly string[]
{
    return mailConfigFiles
        .filter((mailConfigFile) => ENVIRONMENT_READ_PATTERN.test(readFileSync(mailConfigFile, "utf-8")))
        .map((mailConfigFile) => relativePath(packageRootPath, mailConfigFile));
}

function writeFixtureFile(absolutePath: string, contents: string): void
{
    mkdirSync(dirnamePath(absolutePath), { recursive: true });
    writeFileSync(absolutePath, contents, "utf-8");
}

afterEach(() =>
{
    for (const temporaryRootPath of temporaryRootPaths.splice(0))
    {
        rmSync(temporaryRootPath, { recursive: true, force: true });
    }
});

describe("No fixture's mail config reads the environment", () =>
{
    test("every mail config under the module and feature fixture trees, config/mail.ts or an override written there, names its mailers itself", () =>
    {
        const mailConfigFiles = mailConfigFilesUnder(PACKAGE_ROOT_PATH);

        // Guards the guard: a scan that finds no mail config, misses the
        // queue's live fixture, which every mail live case composes over,
        // or misses the mail-sending feature scenario's override, which
        // becomes its app's config/mail.ts under a name of its own, has
        // lost files it exists to check.
        expect(mailConfigFiles.length).toBeGreaterThan(0);
        expect(mailConfigFiles.some((mailConfigFile) => mailConfigFile.includes(joinPath("queue-live-app", "config", "mail.ts")))).toBe(true);
        expect(mailConfigFiles).toContain(
            joinPath(PACKAGE_ROOT_PATH, "tests/Feature/fixtures/mail-sending/overrides/mail-log-with-shop-sender.ts")
        );
        expect(filesReadingTheEnvironment(mailConfigFiles, PACKAGE_ROOT_PATH)).toEqual([]);
    });

    test("the scan reports a fixture's mail config that calls env(), typed or untyped, or reads process.env, and only those", () =>
    {
        const packageRootPath = mkdtempSync(joinPath(tmpdir(), "voltis-mail-fixture-env-"));

        temporaryRootPaths.push(packageRootPath);
        writeFixtureFile(
            joinPath(packageRootPath, "src/modules/Billing/tests/fixtures/billing-app/config/mail.ts"),
            "export { mailConfig } from \"@voltis/modules/Testing/Internal/Mail/MailFixtureDefaults\";\n"
        );
        writeFixtureFile(
            joinPath(packageRootPath, "src/modules/Billing/tests/fixtures/typed-env-app/config/mail.ts"),
            "export const mailConfig = { default: env<string>('MAIL_MAILER', 'log'), mailers: {} };\n"
        );
        writeFixtureFile(
            joinPath(packageRootPath, "tests/Feature/fixtures/untyped-env-app/config/mail.ts"),
            "export const mailConfig = { default: env('MAIL_MAILER'), mailers: {} };\n"
        );
        writeFixtureFile(
            joinPath(packageRootPath, "tests/Feature/fixtures/process-env-app/config/mail.ts"),
            "export const mailConfig = { default: process.env.MAIL_MAILER, mailers: {} };\n"
        );
        // A setting whose name merely ends in "env" is not a read of the environment.
        writeFixtureFile(
            joinPath(packageRootPath, "tests/Feature/fixtures/named-setting-app/config/mail.ts"),
            "export const mailConfig = { default: 'log', mailers: { log: { driver: 'log' } }, devenv: 'x' };\n"
        );

        expect(filesReadingTheEnvironment(mailConfigFilesUnder(packageRootPath), packageRootPath)).toEqual([
            "src/modules/Billing/tests/fixtures/typed-env-app/config/mail.ts",
            "tests/Feature/fixtures/process-env-app/config/mail.ts",
            "tests/Feature/fixtures/untyped-env-app/config/mail.ts",
        ]);
    });

    test("the scan reads an override file written to config/mail.ts under a name of its own, found by its header or its mailConfig export, and no other override", () =>
    {
        // Regression: a scan that read only files at config/mail.ts missed
        // a composed scenario's mail config written as a descriptively
        // named override, so an env() call in one passed the guard.
        const packageRootPath = mkdtempSync(joinPath(tmpdir(), "voltis-mail-fixture-env-"));
        const overridesPath = "tests/Feature/fixtures/composed-mail/overrides";

        temporaryRootPaths.push(packageRootPath);
        writeFixtureFile(
            joinPath(packageRootPath, overridesPath, "mail-from-environment.ts"),
            "// Composed over `minimal-app` as `config/mail.ts`.\nexport const settings = { default: env('MAIL_MAILER') };\n"
        );
        writeFixtureFile(
            joinPath(packageRootPath, "src/modules/Billing/tests/fixtures/billing-live/overrides/mail-without-header.ts"),
            "export const mailConfig = { default: process.env.MAIL_MAILER, mailers: {} };\n"
        );
        writeFixtureFile(
            joinPath(packageRootPath, overridesPath, "mail-log-only.ts"),
            "// Composed over `minimal-app` as `config/mail.ts`.\nexport const mailConfig = { default: 'log', mailers: {} };\n"
        );
        // An override written elsewhere is not a mail config, whatever it reads.
        writeFixtureFile(
            joinPath(packageRootPath, overridesPath, "app-from-environment.ts"),
            "// Composed over `minimal-app` as `config/app.ts`.\nexport const appConfig = { name: env('APP_NAME') };\n"
        );

        const mailConfigFiles = mailConfigFilesUnder(packageRootPath);

        expect(mailConfigFiles.map((mailConfigFile) => relativePath(packageRootPath, mailConfigFile))).toEqual([
            "src/modules/Billing/tests/fixtures/billing-live/overrides/mail-without-header.ts",
            `${overridesPath}/mail-from-environment.ts`,
            `${overridesPath}/mail-log-only.ts`,
        ]);
        expect(filesReadingTheEnvironment(mailConfigFiles, packageRootPath)).toEqual([
            "src/modules/Billing/tests/fixtures/billing-live/overrides/mail-without-header.ts",
            `${overridesPath}/mail-from-environment.ts`,
        ]);
    });
});
