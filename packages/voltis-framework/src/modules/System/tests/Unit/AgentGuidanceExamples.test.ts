import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join as joinPath, relative as relativePath, resolve as resolvePath } from "node:path";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "#voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";

/**
 * The code examples in the AI guidance Voltis ships, compiled as an app's
 * code. An agent copies an example as it stands, so one that calls a
 * method that does not exist, or passes the wrong shape, teaches every
 * app that reads it to fail. Each ```ts block names its path in an app on
 * its first line, and each rule file's examples are compiled together
 * under the starter's compiler settings, beside the starter files every
 * new app has (`shared/`, `bootstrap/`, the users table) and the few app
 * files an example imports without showing, which
 * `fixtures/agent-guidance-examples/<rule file>/` holds for each rule file
 * at their paths in an app. The framework's own type-check leaves that
 * folder out, since its files import `voltis/*` and `@modules/*` as an
 * app does. The names the guidance mentions are held in
 * `AgentGuidance.test.ts`.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);
const COMPILE_CASE_TIMEOUT_MS = 120_000;

const REPOSITORY_ROOT = resolvePath(new URL("../../../../../../../", import.meta.url).pathname);
const AGENTS_ROOT = joinPath(REPOSITORY_ROOT, "packages/voltis-framework/agents");
const TEMPLATE_ROOT = joinPath(REPOSITORY_ROOT, "packages/create-voltis/template");

const EXAMPLE_FIXTURES_ROOT = resolvePath(new URL("../fixtures/agent-guidance-examples", import.meta.url).pathname);

/** The folders and files of the starter that every new app has, which an example may import. */
const STARTER_FILES_EXAMPLES_BUILD_ON: readonly string[] = [
    "shared",
    "bootstrap",
    "modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts",
];

const GUIDANCE_FILE_NAMES: readonly string[] = [
    "README.md",
    ...readdirSync(joinPath(AGENTS_ROOT, "rules")).filter((fileName) => fileName.endsWith(".md")).sort().map((fileName) => `rules/${fileName}`),
];

/** Every ```ts block in a guidance file, by the app path its first line names. */
function examplesIn(guidanceFileName: string): Readonly<Record<string, string>>
{
    const text = readFileSync(joinPath(AGENTS_ROOT, guidanceFileName), "utf-8");
    const examples: Record<string, string> = {};

    for (const match of text.matchAll(/```ts\n([\s\S]*?)```/gu))
    {
        const example = match[1] ?? "";
        const appPath = /^\/\/ (\S+\.ts)\n/u.exec(example)?.[1];

        if (appPath === undefined)
        {
            throw new Error(`An example in ${guidanceFileName} does not name its path in an app on its first line:\n${example}`);
        }

        if (Object.hasOwn(examples, appPath))
        {
            throw new Error(`Two examples in ${guidanceFileName} name the same path, ${appPath}, so one would hide the other.`);
        }

        examples[appPath] = example;
    }

    return examples;
}

/**
 * The app files a rule file's examples import but do not show, by their
 * path in an app. Each holds the least that lets the examples compile, so
 * an example is checked against the real framework and not against these.
 */
function appFilesTheExamplesImport(ruleFileName: string): Readonly<Record<string, string>>
{
    const fixtureFolder = joinPath(EXAMPLE_FIXTURES_ROOT, ruleFileName.replace(/\.md$/u, ""));
    const appFiles: Record<string, string> = {};

    if (existsSync(fixtureFolder) === false)
    {
        return appFiles;
    }

    for (const entry of readdirSync(fixtureFolder, { recursive: true, withFileTypes: true }))
    {
        if (entry.isFile())
        {
            const absolutePath = joinPath(entry.parentPath, entry.name);

            appFiles[relativePath(fixtureFolder, absolutePath)] = readFileSync(absolutePath, "utf-8");
        }
    }

    return appFiles;
}

/** The starter's server files every new app has, by their path in an app, browser code left out. */
function starterFiles(): Readonly<Record<string, string>>
{
    const files: Record<string, string> = {};

    for (const starterPath of STARTER_FILES_EXAMPLES_BUILD_ON)
    {
        const absoluteStarterPath = joinPath(TEMPLATE_ROOT, starterPath);
        const absolutePaths = starterPath.endsWith(".ts")
            ? [absoluteStarterPath]
            : readdirSync(absoluteStarterPath, { recursive: true, withFileTypes: true })
                .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
                .map((entry) => joinPath(entry.parentPath, entry.name))
                .filter((absolutePath) => absolutePath.includes("/resources/") === false);

        for (const absolutePath of absolutePaths)
        {
            files[relativePath(TEMPLATE_ROOT, absolutePath)] = readFileSync(absolutePath, "utf-8");
        }
    }

    return files;
}

/**
 * Whether `importingText` imports the app file at `appPath`: through an
 * alias (`'@modules/Orders/…/PlaceOrderAction'`), or from a file in its
 * own folder (`'./PlaceOrderAction'`).
 */
function isImportedBy(importingText: string, appPath: string): boolean
{
    const pathWithoutExtension = appPath.replace(/\.ts$/u, "");
    const fileNameWithoutExtension = pathWithoutExtension.split("/").at(-1) ?? "";

    return importingText.includes(`'@${pathWithoutExtension}'`) || importingText.includes(`'./${fileNameWithoutExtension}'`);
}

describe("the code examples in the AI guidance", () =>
{
    test.each(GUIDANCE_FILE_NAMES)("each example in %s names its own path in an app on its first line", (guidanceFileName) =>
    {
        expect(() => examplesIn(guidanceFileName)).not.toThrow();
    });

    test("the rule files show examples to check, so the compile cases below check something", () =>
    {
        expect(Object.keys(examplesIn("rules/voltis-app-structure.md"))).toContain("modules/Orders/OrdersModule.ts");
    });

    test("every fixture folder belongs to a rule file, and holds only app files that its examples, or another of its files, import", () =>
    {
        const fixtureFolderNames = readdirSync(EXAMPLE_FIXTURES_ROOT, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
        const foldersWithNoRuleFile = fixtureFolderNames.filter((folderName) => GUIDANCE_FILE_NAMES.includes(`rules/${folderName}.md`) === false);
        const unusedFiles = fixtureFolderNames.flatMap((folderName) =>
        {
            const appFiles = appFilesTheExamplesImport(`${folderName}.md`);
            const examples = foldersWithNoRuleFile.includes(folderName) ? {} : examplesIn(`rules/${folderName}.md`);
            const importingText = [...Object.values(examples), ...Object.values(appFiles)].join("\n");

            return Object.keys(appFiles)
                .filter((appPath) => isImportedBy(importingText, appPath) === false)
                .map((appPath) => `${folderName}/${appPath}`);
        });

        expect(fixtureFolderNames.length).toBeGreaterThan(0);
        expect(foldersWithNoRuleFile).toEqual([]);
        expect(unusedFiles).toEqual([]);
    });

    slowTest.each(GUIDANCE_FILE_NAMES.filter((guidanceFileName) => Object.keys(examplesIn(guidanceFileName)).length > 0))("the examples in %s compile as an app's code", async (guidanceFileName) =>
    {
        const ruleFileName = guidanceFileName.replace(/^rules\//u, "");
        const result = await new GeneratedStubTypeChecker().check({
            ...starterFiles(),
            ...appFilesTheExamplesImport(ruleFileName),
            ...examplesIn(guidanceFileName),
        });

        expect(result).toEqual({ outcome: "clean" });
    }, COMPILE_CASE_TIMEOUT_MS);
});
