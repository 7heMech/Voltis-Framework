import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * `bun run test:changed` and the tsconfig it runs with. `bun test
 * --changed` finds the tests a changed file affects by following
 * imports. It follows a tsconfig path, but not the `#voltis/*` name the
 * framework's `package.json` declares, so the script passes a tsconfig
 * of its own that maps the same name. Without it the script selects no
 * test for a changed source file. This file holds the pieces in step:
 * the script names that tsconfig, its path leads where the
 * `package.json` entry leads, and the framework's main tsconfig has no
 * such path, so every other run resolves the framework's imports as an
 * installed application does.
 */

type TsconfigPaths = {
    readonly extends?: string;
    readonly compilerOptions?: { readonly paths?: Readonly<Record<string, readonly string[]>> };
};

const FRAMEWORK_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const REPOSITORY_ROOT = joinPath(FRAMEWORK_ROOT, "..", "..");
const INTERNAL_IMPORT_NAME = "#voltis/*";
const CHANGED_TESTS_TSCONFIG = "tsconfig.test-changed.json";

/** A tsconfig of the framework's as written, comments and trailing commas read as the compiler reads them. */
function readTsconfig(fileName: string): TsconfigPaths
{
    const parsed = ts.readConfigFile(joinPath(FRAMEWORK_ROOT, fileName), ts.sys.readFile);

    if (parsed.error !== undefined)
    {
        throw new Error(`Cannot read ${fileName}: ${ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n")}`);
    }

    return parsed.config as TsconfigPaths;
}

function readJson<Shape>(filePath: string): Shape
{
    return JSON.parse(readFileSync(filePath, "utf-8")) as Shape;
}

describe("the tsconfig bun run test:changed runs with", () =>
{
    test("the test:changed script passes it to bun test as its tsconfig", () =>
    {
        const scripts = readJson<{ readonly scripts: Readonly<Record<string, string>> }>(joinPath(REPOSITORY_ROOT, "package.json")).scripts;

        expect(scripts["test:changed"]).toContain("--changed");
        expect(scripts["test:changed"]).toContain(`--tsconfig-override ${CHANGED_TESTS_TSCONFIG}`);
    });

    test("it extends the framework's tsconfig and maps #voltis/* to the folder the package.json entry names", () =>
    {
        const changedTestsConfig = readTsconfig(CHANGED_TESTS_TSCONFIG);
        const declaredImports = readJson<{ readonly imports: Readonly<Record<string, string>> }>(joinPath(FRAMEWORK_ROOT, "package.json")).imports;
        const mappedPaths = changedTestsConfig.compilerOptions?.paths?.[INTERNAL_IMPORT_NAME] ?? [];

        expect(changedTestsConfig.extends).toBe("./tsconfig.json");
        expect(mappedPaths).toEqual(["./src/*"]);
        // The package.json entry names the same files, with their extension.
        expect(declaredImports[INTERNAL_IMPORT_NAME]).toBe(`${mappedPaths[0]}.ts`);
    });

    test("the framework's main tsconfig maps no #voltis/* path, so every other run resolves it through package.json", () =>
    {
        const mainConfigPaths = readTsconfig("tsconfig.json").compilerOptions?.paths ?? {};

        expect(Object.keys(mainConfigPaths)).not.toContain(INTERNAL_IMPORT_NAME);
    });
});
