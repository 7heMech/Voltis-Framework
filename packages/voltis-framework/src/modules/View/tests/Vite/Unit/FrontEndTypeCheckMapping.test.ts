import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";

import ts from "typescript";

import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "#voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";
import { BrowserImportGuard } from "#voltis/modules/View/Vite/BrowserImportGuard";

/**
 * An import written `import type` never reaches Vite, so the browser
 * import guard cannot see it; the front-end type-check refuses it
 * instead. An application's `tsconfig.resources.json` sends `voltis` and
 * every `voltis/*` path into `FrontEndTypeCheck/`, where the paths
 * browser code may import have files, and every other path falls
 * through to a file that is not a module, so the import fails naming
 * that file.
 *
 * The mapping fails open: a path whose target does not exist is left to
 * TypeScript's normal resolution, and the refusal is gone with no
 * error. So the targets are pinned to exist, and the folder's files to
 * match the guard's list exactly.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

const FRAMEWORK_ROOT = resolvePath(new URL("../../../../../../", import.meta.url).pathname);
const REPOSITORY_ROOT = resolvePath(FRAMEWORK_ROOT, "../..");
const TYPE_CHECK_FOLDER = joinPath(FRAMEWORK_ROOT, "src/modules/View/Vite/FrontEndTypeCheck");
const STUB_FILE_NAME = "voltis-server-code-cannot-be-imported-by-browser-code.d.ts";
const INSTALLED_FRAMEWORK_PREFIX = "./node_modules/voltis/";

const SHIPPED_RESOURCES_CONFIGS = [
    ["the template", joinPath(REPOSITORY_ROOT, "packages/create-voltis/template/tsconfig.resources.json")],
    ["the example app", joinPath(REPOSITORY_ROOT, "apps/example-app/tsconfig.resources.json")],
] as const;

type ResourcesTsconfig = {
    readonly compilerOptions: { readonly paths: Readonly<Record<string, readonly string[]>> };
};

function readTsconfig(tsconfigPath: string): ResourcesTsconfig
{
    const readResult = ts.readConfigFile(tsconfigPath, ts.sys.readFile);

    if (readResult.error !== undefined)
    {
        throw new Error(`${tsconfigPath} could not be read as a tsconfig.`);
    }

    return readResult.config as ResourcesTsconfig;
}

/** A mapping target as it lands in an installed application, where `./node_modules/voltis/` is the framework's root. */
function installedTargetOf(target: string): string
{
    if (target.startsWith(INSTALLED_FRAMEWORK_PREFIX) === false)
    {
        throw new Error(`The target ${target} was expected to point into the installed framework.`);
    }

    return joinPath(FRAMEWORK_ROOT, target.slice(INSTALLED_FRAMEWORK_PREFIX.length));
}

/** The framework paths the browser's code may import, as the guard lists them. */
function browserEntries(): readonly string[]
{
    // Read off the guard itself, so this list can never drift from it.
    return (BrowserImportGuard as unknown as { readonly BROWSER_ENTRIES: readonly string[] }).BROWSER_ENTRIES;
}

function packageExports(): Readonly<Record<string, string>>
{
    return (JSON.parse(readFileSync(joinPath(FRAMEWORK_ROOT, "package.json"), "utf-8")) as { readonly exports: Record<string, string> }).exports;
}

/** The source file a `#voltis/*` path names, as the package's `imports` map it, written as the `exports` map writes one. */
function sourceFileOfPrivatePath(privateImportPath: string): string
{
    const privateImports = (JSON.parse(readFileSync(joinPath(FRAMEWORK_ROOT, "package.json"), "utf-8")) as { readonly imports: Record<string, string> }).imports;
    const privatePattern = "#voltis/*";

    return (privateImports[privatePattern] ?? "").replace("*", privateImportPath.slice(privatePattern.length - 1));
}

describe("the front-end type-check's mapping", () =>
{
    describe.each(SHIPPED_RESOURCES_CONFIGS)("in %s's tsconfig.resources.json", (_label, tsconfigPath) =>
    {
        test("voltis is sent to the stub, which exists", () =>
        {
            const targets = readTsconfig(tsconfigPath).compilerOptions.paths["voltis"] ?? [];

            expect(targets.map(installedTargetOf)).toEqual([joinPath(TYPE_CHECK_FOLDER, STUB_FILE_NAME)]);
            expect(existsSync(joinPath(TYPE_CHECK_FOLDER, STUB_FILE_NAME))).toBe(true);
        });

        test("voltis/* is sent to the type-check folder first and the stub after, and both exist", () =>
        {
            const targets = readTsconfig(tsconfigPath).compilerOptions.paths["voltis/*"] ?? [];

            expect(targets.map(installedTargetOf)).toEqual([joinPath(TYPE_CHECK_FOLDER, "*"), joinPath(TYPE_CHECK_FOLDER, STUB_FILE_NAME)]);
            expect(statSync(TYPE_CHECK_FOLDER).isDirectory()).toBe(true);
        });
    });

    describe("the type-check folder", () =>
    {
        test("holds a file for each path the browser's code may import, one for voltis/vite, the stub, and nothing else", () =>
        {
            const expectedFiles = [
                ...browserEntries().map((entry) => `${entry.slice("voltis/".length)}.d.ts`),
                "vite.d.ts",
                STUB_FILE_NAME,
            ].sort();

            expect(readdirSync(TYPE_CHECK_FOLDER).sort()).toEqual(expectedFiles);
        });

        test.each([...["voltis/client"], "voltis/vite"])("%s re-exports exactly what the package's exports map gives that path", (frameworkPath) =>
        {
            const typeCheckFile = joinPath(TYPE_CHECK_FOLDER, `${frameworkPath.slice("voltis/".length)}.d.ts`);
            const reExport = /^export \* from "([^"]+)";$/mu.exec(readFileSync(typeCheckFile, "utf-8"))?.[1];
            const exportedTarget = packageExports()[`./${frameworkPath.slice("voltis/".length)}`];

            expect(reExport).toBeDefined();
            expect(exportedTarget).toBeDefined();
            expect(sourceFileOfPrivatePath(reExport ?? "")).toBe(exportedTarget ?? "");
        });

        test.each([...["voltis/client"], "voltis/vite"])("%s re-exports through the package's own #voltis path, never a relative one, so an installed package answers it with a declaration", (frameworkPath) =>
        {
            const typeCheckFile = joinPath(TYPE_CHECK_FOLDER, `${frameworkPath.slice("voltis/".length)}.d.ts`);
            const importedPaths = [...readFileSync(typeCheckFile, "utf-8").matchAll(/^(?:export|import)\b[^"']*["']([^"']+)["'];$/gmu)]
                .map((match) => match[1] ?? "");

            // A relative path names the source file itself, whatever the
            // package holds, so a front-end type-check would read the
            // framework's source through it.
            expect(importedPaths.length).toBeGreaterThan(0);
            expect(importedPaths.filter((importedPath) => importedPath.startsWith("#voltis/") === false)).toEqual([]);
        });

        test("every other path the package exports has no file there, so it reaches the stub", () =>
        {
            const allowedPaths = new Set([...browserEntries(), "voltis/vite"]);
            const otherPaths = Object.keys(packageExports())
                .map((exportKey) => (exportKey === "." ? "voltis" : `voltis/${exportKey.slice(2)}`))
                .filter((frameworkPath) => allowedPaths.has(frameworkPath) === false);

            expect(otherPaths.length).toBeGreaterThan(20);

            for (const frameworkPath of otherPaths)
            {
                const name = frameworkPath === "voltis" ? "voltis" : frameworkPath.slice("voltis/".length);

                expect(existsSync(joinPath(TYPE_CHECK_FOLDER, `${name}.d.ts`))).toBe(false);
                expect(existsSync(joinPath(TYPE_CHECK_FOLDER, name))).toBe(false);
            }
        });

        test("the stub declares no import and no export, so TypeScript reads it as a script and an import of it fails", () =>
        {
            const stubSource = readFileSync(joinPath(TYPE_CHECK_FOLDER, STUB_FILE_NAME), "utf-8");
            const sourceFile = ts.createSourceFile(STUB_FILE_NAME, stubSource, ts.ScriptTarget.ESNext, true);

            expect(sourceFile.statements.length).toBe(0);
        });
    });

    describe("an import of server code that Vite never sees", () =>
    {
        slowTest("a plain type file a page imports, holding an import type of server code, fails once, at that import", async () =>
        {
            const result = await new GeneratedStubTypeChecker().checkFrontEnd({
                "modules/Calendar/resources/pages/index.ts":
                    "import type { CalendarEventJson } from '../../Interface/Resources/CalendarEventJson';\n" +
                    "export const events: CalendarEventJson[] = [];\n",
                "modules/Calendar/Interface/Resources/CalendarEventJson.ts":
                    "import type { HttpStatus } from 'voltis/http';\n" +
                    "export type CalendarEventJson = { readonly title: string; readonly status: HttpStatus };\n",
            });
            const diagnostics = result.outcome === "failed" ? result.diagnostics : "";

            expect(diagnostics.match(/error TS\d+/gu)).toEqual(["error TS2306"]);
            expect(diagnostics).toContain("modules/Calendar/Interface/Resources/CalendarEventJson.ts(1,");
            expect(diagnostics).toContain(STUB_FILE_NAME);
        }, 60_000);

        slowTest("a server file a page imports, holding a value import of server code, fails once, at that import", async () =>
        {
            const result = await new GeneratedStubTypeChecker().checkFrontEnd({
                "modules/Calendar/resources/pages/index.ts":
                    "import { calendarPages } from '../../Interface/Routes/calendar.pages';\n" +
                    "export const home = calendarPages.index;\n",
                "modules/Calendar/Interface/Routes/calendar.pages.ts":
                    "import { HttpStatus } from 'voltis/http';\n" +
                    "export const calendarPages = { index: '/calendar', okStatus: HttpStatus.OK };\n",
            });
            const diagnostics = result.outcome === "failed" ? result.diagnostics : "";

            expect(diagnostics.match(/error TS\d+/gu)).toEqual(["error TS2306"]);
            expect(diagnostics).toContain("modules/Calendar/Interface/Routes/calendar.pages.ts(1,");
        }, 60_000);
    });
});
