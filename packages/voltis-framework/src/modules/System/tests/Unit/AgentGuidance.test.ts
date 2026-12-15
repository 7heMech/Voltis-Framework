import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname as dirnamePath, join as joinPath, resolve as resolvePath } from "node:path";

/**
 * The guidance Voltis ships for AI agents building an app: the entry
 * `agents/README.md`, a rule file per area in `agents/rules/`, and the
 * starter's `AGENTS.md` and `CLAUDE.md`, which lead an app's agent to
 * them. An agent takes every name in them as fact, so a docs path,
 * a command, a script or an import that no longer exists teaches it to
 * call something that is not there. This file holds that every one of
 * those names is real, that the entry imports every rule file once, so
 * Claude Code loads them all, that the starter's files lead to the
 * entry, and that each file says what it is and keeps to the length a
 * session can afford. The code examples are type-checked in
 * `AgentGuidanceExamples.test.ts`.
 */

type GuidanceFile = {
    /** The file's path from the repository's root, for messages. */
    readonly repositoryPath: string;

    readonly absolutePath: string;
    readonly text: string;
};

const REPOSITORY_ROOT = resolvePath(new URL("../../../../../../../", import.meta.url).pathname);
const FRAMEWORK_ROOT = joinPath(REPOSITORY_ROOT, "packages/voltis-framework");
const AGENTS_ROOT = joinPath(FRAMEWORK_ROOT, "agents");
const DOCS_ROOT = joinPath(FRAMEWORK_ROOT, "docs");
const TEMPLATE_ROOT = joinPath(REPOSITORY_ROOT, "packages/create-voltis/template");

const OPENING_OF_FRAMEWORK_GUIDANCE = "This is guidance for an AI agent building an application with Voltis";
const MAXIMUM_LINES = 200;

/** The commands `bun voltis` runs that no file declares with `defineSignature()`. */
const BUILT_IN_COMMANDS: readonly string[] = ["list"];

/** Where an app's `node_modules/voltis/` is in this repository, and the one folder only a release build makes. */
const INSTALLED_PACKAGE_PREFIX = "node_modules/voltis/";
const BUILT_DECLARATIONS_FOLDER = "dist/types/";

function guidanceFileAt(absolutePath: string): GuidanceFile
{
    return {
        repositoryPath: absolutePath.slice(REPOSITORY_ROOT.length + 1),
        absolutePath: absolutePath,
        text: readFileSync(absolutePath, "utf-8"),
    };
}

const RULE_FILE_NAMES: readonly string[] = readdirSync(joinPath(AGENTS_ROOT, "rules"))
    .filter((fileName) => fileName.endsWith(".md"))
    .sort();
const ENTRY = guidanceFileAt(joinPath(AGENTS_ROOT, "README.md"));
const RULE_FILES: readonly GuidanceFile[] = RULE_FILE_NAMES.map((fileName) => guidanceFileAt(joinPath(AGENTS_ROOT, "rules", fileName)));
const FRAMEWORK_GUIDANCE: readonly GuidanceFile[] = [ENTRY, ...RULE_FILES];
const TEMPLATE_AGENTS_FILE = guidanceFileAt(joinPath(TEMPLATE_ROOT, "AGENTS.md"));
const TEMPLATE_CLAUDE_FILE = guidanceFileAt(joinPath(TEMPLATE_ROOT, "CLAUDE.md"));
const ALL_GUIDANCE: readonly GuidanceFile[] = [...FRAMEWORK_GUIDANCE, TEMPLATE_AGENTS_FILE, TEMPLATE_CLAUDE_FILE];

/** The text outside fenced code blocks. */
function proseOf(text: string): string
{
    return text.replace(/```[\s\S]*?```/gu, "");
}

/** Every `code span` in the text outside fenced code blocks. */
function codeSpansIn(text: string): string[]
{
    return [...proseOf(text).matchAll(/`([^`\n]+)`/gu)].map((match) => match[1] ?? "");
}

/** The first paragraph after the file's title. */
function openingParagraphOf(text: string): string
{
    return text.split("\n\n").find((paragraph) => paragraph.startsWith("#") === false) ?? "";
}

/**
 * Where a page a guidance file names by its own path is: a rule file by
 * its name (`voltis-http.md`, or `rules/voltis-http.md` from the entry),
 * a file at the top of the docs or the starter by its name (`README.md`,
 * `AGENTS.md`), and every other page by its path from the docs folder
 * (`config/env.md`).
 */
function pageLocationOf(pagePath: string): string
{
    const ruleFileName = pagePath.replace(/^rules\//u, "");

    if (pagePath.includes("/") === false || pagePath.startsWith("rules/"))
    {
        const candidates = [joinPath(AGENTS_ROOT, "rules", ruleFileName), joinPath(DOCS_ROOT, pagePath), joinPath(TEMPLATE_ROOT, pagePath)];

        return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0] ?? "";
    }

    return joinPath(DOCS_ROOT, pagePath);
}

/** Every file under `folderPath`, by its absolute path. */
function filesUnder(folderPath: string): string[]
{
    return readdirSync(folderPath, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => joinPath(entry.parentPath, entry.name));
}

/** Every command name a `defineSignature("…")` in `text` declares. */
function commandNamesDeclaredIn(text: string): readonly string[]
{
    return [...text.matchAll(/defineSignature\(\s*["']([a-z][a-z0-9:-]*)/gu)].map((match) => match[1] ?? "");
}

/**
 * Every command an app can run: those the framework's source and the
 * starter declare, tests left out, and those the guidance file's own
 * examples declare, since an example shows an app's command and then
 * how to run it.
 */
function commandNamesAvailableTo(guidance: GuidanceFile): ReadonlySet<string>
{
    const sourceFiles = [...filesUnder(joinPath(FRAMEWORK_ROOT, "src")), ...filesUnder(TEMPLATE_ROOT)]
        .filter((filePath) => filePath.endsWith(".ts") && filePath.includes("/tests/") === false);

    return new Set<string>([
        ...BUILT_IN_COMMANDS,
        ...sourceFiles.flatMap((sourceFile) => commandNamesDeclaredIn(readFileSync(sourceFile, "utf-8"))),
        ...commandNamesDeclaredIn(guidance.text),
    ]);
}

function readJson<ShapeType>(absolutePath: string): ShapeType
{
    return JSON.parse(readFileSync(absolutePath, "utf-8")) as ShapeType;
}

describe("the AI guidance Voltis ships", () =>
{
    test("found the entry and the rule files, so the cases below read real files", () =>
    {
        expect(RULE_FILE_NAMES).toContain("voltis-app-structure.md");
        expect(RULE_FILE_NAMES).toContain("voltis-security.md");
    });

    test.each(FRAMEWORK_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))("%s opens by saying it is guidance for building an app, not a rule for working on the framework", (_, guidance) =>
    {
        const openingParagraph = openingParagraphOf(guidance.text);

        expect(openingParagraph.startsWith(OPENING_OF_FRAMEWORK_GUIDANCE)).toBe(true);
        expect(openingParagraph).toContain("not");
        expect(openingParagraph).toContain("framework itself");
    });

    test.each(FRAMEWORK_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))(`%s keeps to ${MAXIMUM_LINES} lines, since Claude Code loads every file at the start of a session`, (_, guidance) =>
    {
        expect(guidance.text.split("\n").length).toBeLessThanOrEqual(MAXIMUM_LINES);
    });

    test("the entry imports every rule file exactly once, so Claude Code loads each of them", () =>
    {
        const importedRuleFiles = [...ENTRY.text.matchAll(/^- @rules\/([a-z0-9-]+\.md) /gmu)].map((match) => match[1] ?? "");

        expect(importedRuleFiles.toSorted()).toEqual([...RULE_FILE_NAMES]);
    });

    test.each(ALL_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))("every relative path %s names leads to a file or folder that exists", (_, guidance) =>
    {
        const missingPaths = codeSpansIn(guidance.text)
            .filter((codeSpan) => codeSpan.startsWith("../"))
            .filter((relativeSpan) => existsSync(resolvePath(dirnamePath(guidance.absolutePath), relativeSpan.split("#")[0] ?? "")) === false);

        expect(missingPaths).toEqual([]);
    });

    test.each(ALL_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))("every node_modules/voltis/ path %s names is in the package", (_, guidance) =>
    {
        const missingPaths = codeSpansIn(guidance.text)
            .filter((codeSpan) => codeSpan.startsWith(INSTALLED_PACKAGE_PREFIX) && codeSpan.includes("<") === false)
            .map((installedPath) => installedPath.slice(INSTALLED_PACKAGE_PREFIX.length))
            .filter((packagePath) => packagePath.startsWith(BUILT_DECLARATIONS_FOLDER) === false)
            .filter((packagePath) => existsSync(joinPath(FRAMEWORK_ROOT, packagePath)) === false);

        expect(missingPaths).toEqual([]);
    });

    test.each(ALL_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))("every page %s names by its own path, such as `config/env.md` or `voltis-http.md`, exists", (_, guidance) =>
    {
        const missingPages = codeSpansIn(guidance.text)
            .filter((codeSpan) => /^[a-z0-9-]+(\/[a-z0-9.-]+)*\.md(#[\w-]+)?$/iu.test(codeSpan))
            .map((pageSpan) => pageSpan.split("#")[0] ?? "")
            .filter((pagePath) => existsSync(pageLocationOf(pagePath)) === false);

        expect(missingPages).toEqual([]);
    });

    test("the entry's lookup table and its first pages lead to docs and source files that exist", () =>
    {
        const tableRows = ENTRY.text.split("\n").filter((line) => line.startsWith("| `voltis/"));
        const pagesLine = ENTRY.text.split("\n").find((line) => line.startsWith("**Pages to start with:**")) ?? "";
        const docsPaths = [...tableRows.flatMap((row) => codeSpansIn(row.split("|")[2] ?? "")), ...codeSpansIn(pagesLine)];
        const sourcePaths = tableRows.flatMap((row) => codeSpansIn(row.split("|")[3] ?? ""));

        // A table this case failed to read would pass it for the wrong reason.
        expect(tableRows.length).toBeGreaterThan(15);
        expect(docsPaths.filter((docsPath) => existsSync(joinPath(DOCS_ROOT, docsPath)) === false)).toEqual([]);
        expect(sourcePaths.filter((sourcePath) => existsSync(joinPath(FRAMEWORK_ROOT, "src/modules", sourcePath)) === false)).toEqual([]);
    });

    test.each(ALL_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))("every bun voltis command %s names is one the framework, the starter or the file's own example declares", (_, guidance) =>
    {
        const commandNames = commandNamesAvailableTo(guidance);
        const unknownCommands = [...guidance.text.matchAll(/bun voltis ([a-z][a-z0-9:-]*)/gu)]
            .map((match) => match[1] ?? "")
            .filter((commandName) => commandName.endsWith(":") === false && commandNames.has(commandName) === false);

        expect(unknownCommands).toEqual([]);
    });

    test.each(ALL_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))("every bun run script %s names is one a new app has", (_, guidance) =>
    {
        const scripts = readJson<{ readonly scripts: Readonly<Record<string, string>> }>(joinPath(TEMPLATE_ROOT, "package.json")).scripts;
        const unknownScripts = [...guidance.text.matchAll(/bun run ([a-z][a-z0-9:-]*)/gu)]
            .map((match) => match[1] ?? "")
            .filter((scriptName) => Object.hasOwn(scripts, scriptName) === false);

        expect(unknownScripts).toEqual([]);
    });

    test.each(ALL_GUIDANCE.map((guidance) => [guidance.repositoryPath, guidance] as const))("every voltis/* import %s names is one the package exports", (_, guidance) =>
    {
        const exportedPaths = Object.keys(readJson<{ readonly exports: Readonly<Record<string, string>> }>(joinPath(FRAMEWORK_ROOT, "package.json")).exports);
        const unknownImports = [...guidance.text.matchAll(/[`'"]voltis\/([a-z-]+)[`'"]/gu)]
            .map((match) => match[1] ?? "")
            .filter((entryName) => exportedPaths.includes(`./${entryName}`) === false);

        expect(unknownImports).toEqual([]);
    });
});

describe("the starter's entry files for AI agents", () =>
{
    test("AGENTS.md says what it is, and leads an agent to the entry in the installed package", () =>
    {
        expect(openingParagraphOf(TEMPLATE_AGENTS_FILE.text)).toContain("This file is for AI agents working in an app made with `bun create voltis`.");
        expect(codeSpansIn(TEMPLATE_AGENTS_FILE.text)).toContain("node_modules/voltis/agents/README.md");
    });

    test("CLAUDE.md says what it is, and imports AGENTS.md and the entry, which the package ships", () =>
    {
        const imports = [...TEMPLATE_CLAUDE_FILE.text.matchAll(/^@(\S+)$/gmu)].map((match) => match[1] ?? "");
        const shippedFolders = readJson<{ readonly files: readonly string[] }>(joinPath(FRAMEWORK_ROOT, "package.json")).files;

        expect(openingParagraphOf(TEMPLATE_CLAUDE_FILE.text)).toContain("Claude Code reads this file in an app made with `bun create voltis`.");
        expect(imports).toEqual(["AGENTS.md", "node_modules/voltis/agents/README.md"]);
        expect(existsSync(joinPath(TEMPLATE_ROOT, "AGENTS.md"))).toBe(true);
        expect(existsSync(joinPath(AGENTS_ROOT, "README.md"))).toBe(true);
        expect(shippedFolders).toContain("agents");
    });
});
