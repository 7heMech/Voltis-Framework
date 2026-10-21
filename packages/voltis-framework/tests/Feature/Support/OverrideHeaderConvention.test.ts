import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath, relative as relativePath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Convention drift guard over the real committed fixture trees: every
 * override file under a `fixtures/<scenario>/overrides/` directory starts
 * with a `// Composed over \`<base>\` as \`<app-relative-path>\`.` header
 * line, per the feature-testing rules. It scans both tiers that compose
 * fixtures: the feature tier's `tests/Feature/fixtures/`, and each
 * module's own `src/modules/<Module>/tests/fixtures/`.
 *
 * The header is load-bearing — a path-form override's path names its
 * destination, but only the header names the BASE the scenario composes
 * over. The guard exists because override files routinely arrive by file
 * MOVE rather than edit, and a move preserves bytes: nothing else fails
 * when a moved file lands without the header, so without this scan the
 * convention erodes silently one relocation at a time.
 */

const PACKAGE_ROOT_PATH = fileURLToPath(new URL("../../../", import.meta.url));
const FEATURE_FIXTURES_ROOT_PATH = fileURLToPath(new URL("../fixtures", import.meta.url));
const MODULES_ROOT_PATH = joinPath(PACKAGE_ROOT_PATH, "src", "modules");
// The load-bearing parts are the base name and the destination path; a
// trailing note after the closing backtick (e.g. "(the base carries none).")
// is legitimate.
const OVERRIDE_HEADER_PATTERN = /^\/\/ Composed over `[^`]+` as `[^`]+`/;

/** The `.ts` files under every `<scenario>/overrides/` directory of one fixtures root. */
function collectOverrideFilePaths(fixturesRootPath: string): string[]
{
    const overrideFilePaths: string[] = [];

    for (const fixtureEntry of readdirSync(fixturesRootPath, { withFileTypes: true }))
    {
        if (fixtureEntry.isDirectory() === false)
        {
            continue;
        }

        const overridesDirectoryPath = joinPath(fixturesRootPath, fixtureEntry.name, "overrides");

        // A fixture with no overrides/ directory is a committed app, not a
        // composition area — nothing for this guard to check there.
        if (existsSync(overridesDirectoryPath) === false)
        {
            continue;
        }

        const overrideEntries = readdirSync(overridesDirectoryPath, { recursive: true }) as string[];

        for (const overrideEntry of overrideEntries)
        {
            if (overrideEntry.endsWith(".ts"))
            {
                overrideFilePaths.push(joinPath(overridesDirectoryPath, overrideEntry));
            }
        }
    }

    return overrideFilePaths;
}

/** Each module's own `tests/fixtures/` root, for the modules that have one. */
function moduleFixturesRootPaths(modulesRootPath: string): string[]
{
    return readdirSync(modulesRootPath, { withFileTypes: true })
        .filter((moduleEntry) => moduleEntry.isDirectory())
        .map((moduleEntry) => joinPath(modulesRootPath, moduleEntry.name, "tests", "fixtures"))
        .filter((fixturesRootPath) => existsSync(fixturesRootPath));
}

/** The override files under every module's fixtures root. */
function collectModuleOverrideFilePaths(modulesRootPath: string): string[]
{
    return moduleFixturesRootPaths(modulesRootPath).flatMap((fixturesRootPath) => collectOverrideFilePaths(fixturesRootPath));
}

/** The files among `overrideFilePaths` whose first line is not the header, relative to `reportRootPath`. */
function filesMissingHeader(overrideFilePaths: readonly string[], reportRootPath: string): string[]
{
    return overrideFilePaths
        .filter((overrideFilePath) =>
        {
            const firstLine = readFileSync(overrideFilePath, "utf-8").split("\n", 1)[0] ?? "";

            return OVERRIDE_HEADER_PATTERN.test(firstLine) === false;
        })
        .map((overrideFilePath) => relativePath(reportRootPath, overrideFilePath));
}

function writeFixtureFile(absolutePath: string, contents: string): void
{
    mkdirSync(dirnamePath(absolutePath), { recursive: true });
    writeFileSync(absolutePath, contents, "utf-8");
}

const temporaryRootPaths: string[] = [];

afterEach(() =>
{
    for (const temporaryRootPath of temporaryRootPaths.splice(0))
    {
        rmSync(temporaryRootPath, { recursive: true, force: true });
    }
});

describe("Override file convention — the composed-over header", () => {
    test("every .ts file under the feature tier's fixtures/*/overrides/ trees starts with the composed-over header", () => {
        const overrideFilePaths = collectOverrideFilePaths(FEATURE_FIXTURES_ROOT_PATH);

        // Guards the guard: if the fixtures layout ever moves and the scan
        // finds nothing, fail loudly here rather than passing vacuously.
        expect(overrideFilePaths.length).toBeGreaterThan(0);
        expect(filesMissingHeader(overrideFilePaths, FEATURE_FIXTURES_ROOT_PATH)).toEqual([]);
    });

    test("every .ts file under a module's tests/fixtures/*/overrides/ trees starts with the composed-over header", () => {
        const overrideFilePaths = collectModuleOverrideFilePaths(MODULES_ROOT_PATH);

        // The Database module's live-app fixture composes through override
        // files, so a scan that finds none has lost the module tier.
        expect(overrideFilePaths.length).toBeGreaterThan(0);
        expect(overrideFilePaths.some((overrideFilePath) => overrideFilePath.includes(joinPath("Database", "tests", "fixtures", "live-app", "overrides")))).toBe(true);
        expect(filesMissingHeader(overrideFilePaths, MODULES_ROOT_PATH)).toEqual([]);
    });

    test("the module-tier scan reports a module's override that lacks the header, and only that one", () => {
        const modulesRootPath = mkdtempSync(joinPath(tmpdir(), "voltis-override-header-"));
        temporaryRootPaths.push(modulesRootPath);

        writeFixtureFile(
            joinPath(modulesRootPath, "Billing", "tests", "fixtures", "billing-app", "overrides", "config", "app.ts"),
            "// Composed over `billing-app` as `config/app.ts`.\nexport const app = {};\n"
        );
        writeFixtureFile(
            joinPath(modulesRootPath, "Billing", "tests", "fixtures", "billing-app", "overrides", "modules", "Invoices", "InvoicesModule.ts"),
            "export class InvoicesModule {}\n"
        );
        // A module without fixtures, and a committed fixture without an
        // overrides/ directory, give the scan nothing to check.
        mkdirSync(joinPath(modulesRootPath, "Hashing", "tests", "Unit"), { recursive: true });
        writeFixtureFile(joinPath(modulesRootPath, "Billing", "tests", "fixtures", "committed-app", "main.ts"), "export {};\n");

        const overrideFilePaths = collectModuleOverrideFilePaths(modulesRootPath);

        expect(overrideFilePaths.length).toBe(2);
        expect(filesMissingHeader(overrideFilePaths, modulesRootPath)).toEqual([
            joinPath("Billing", "tests", "fixtures", "billing-app", "overrides", "modules", "Invoices", "InvoicesModule.ts"),
        ]);
    });
});
