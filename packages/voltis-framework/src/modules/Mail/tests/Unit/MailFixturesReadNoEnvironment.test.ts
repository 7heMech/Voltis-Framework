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
 */

const PACKAGE_ROOT_PATH: string = fileURLToPath(new URL("../../../../../", import.meta.url));

/** Every tree of committed fixture apps: each module's own, and the feature tier's. */
const FIXTURE_ROOT_PATTERNS: readonly string[] = ["src/modules/*/tests/fixtures", "tests/Feature/fixtures"];

/** A call of `env()`, typed or not, or a direct read of the process environment. */
const ENVIRONMENT_READ_PATTERN: RegExp = /\benv\s*(?:<[^>]*>)?\s*\(|process\.env|Bun\.env/;

const temporaryRootPaths: string[] = [];

/** Every `config/mail.ts` under the fixture trees of `packageRootPath`, as absolute paths. */
function mailConfigFilesUnder(packageRootPath: string): readonly string[]
{
    const mailConfigFiles: string[] = [];

    for (const fixtureRootPattern of FIXTURE_ROOT_PATTERNS)
    {
        const glob = new Bun.Glob(`${fixtureRootPattern}/**/config/mail.ts`);

        for (const matchedPath of glob.scanSync({ cwd: packageRootPath, onlyFiles: true, dot: false, followSymlinks: false }))
        {
            mailConfigFiles.push(joinPath(packageRootPath, matchedPath));
        }
    }

    return mailConfigFiles.sort();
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
    test("every config/mail.ts under the module and feature fixture trees names its mailers itself", () =>
    {
        const mailConfigFiles = mailConfigFilesUnder(PACKAGE_ROOT_PATH);

        // Guards the guard: a scan that finds no mail config, or misses the
        // queue's live fixture, which every mail live case composes over,
        // has lost the trees it exists to check.
        expect(mailConfigFiles.length).toBeGreaterThan(0);
        expect(mailConfigFiles.some((mailConfigFile) => mailConfigFile.includes(joinPath("queue-live-app", "config", "mail.ts")))).toBe(true);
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
});
