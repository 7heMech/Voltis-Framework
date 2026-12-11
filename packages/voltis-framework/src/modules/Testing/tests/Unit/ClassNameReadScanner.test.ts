import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ClassNameReadScanner } from "#voltis/modules/Testing/Internal/TypeScript/ClassNameReadScanner";

/**
 * The scanner finds each way code reads a class's or a function's
 * name, and passes over the `name` data carries, an error instance's
 * included. It judges a read by its type, so it also refuses a file
 * whose import does not resolve: a scan that could not see an imported
 * class would report no read of its name and pass while seeing nothing.
 * Each case builds a small project in a temp directory and scans it with
 * the real compiler.
 */

const PROJECT_TSCONFIG = {
    compilerOptions: {
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
        lib: ["ESNext"],
        types: [],
        strict: true,
        noEmit: true,
    },
    include: ["**/*.ts"],
};

/** Every way a class's or a function's name is read, one a line. */
const READS_SOURCE = [
    "export class Widget {}",
    "export function makeWidget(): Widget { return new Widget(); }",
    "const widgetClass: typeof Widget = Widget;",
    "export const byClass = Widget.name;",
    "export const byVariable = widgetClass.name;",
    "export const byConstructor = new Widget().constructor.name;",
    "export const byFunction = makeWidget.name;",
    'export const byStringKey = Widget["name"];',
    "export const { name: byDestructuring } = Widget;",
    "export const byArrowFunction = ((): number => 1).name;",
].join("\n");

/**
 * The `name` data carries, an error instance's included: none of it is a
 * read of a class's name.
 */
const DATA_SOURCE = [
    "export type Column = { readonly name: string };",
    'const column: Column = { name: "title" };',
    "export const columnName = column.name;",
    'export const columns: readonly Column[] = [{ name: "id" }];',
    "export const listedNames = columns.map((listed) => listed.name);",
    "export class NamedError extends Error",
    "{",
    "    public constructor()",
    "    {",
    '        super("failed");',
    '        this.name = "NamedError";',
    "    }",
    "}",
    "export const instanceName = new NamedError().name;",
    'export const relation = { name: "author", target: { name: "users" } };',
    "export const targetName = relation.target.name;",
    "export const { name: destructuredData } = column;",
].join("\n");

let projectPath: string;

beforeEach(async () => {
    projectPath = await mkdtemp(joinPath(tmpdir(), "voltis-name-scan-"));
});

afterEach(async () => {
    await rm(projectPath, { recursive: true, force: true });
});

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/**
 * The project's tsconfig and the sources given, written under its temp
 * root, with each source's absolute path.
 */
async function writeProject(sourcesByName: Readonly<Record<string, string>>): Promise<{ readonly tsconfigPath: string; readonly filePaths: readonly string[] }>
{
    const tsconfigPath = joinPath(projectPath, "tsconfig.json");

    await writeFixtureFile(tsconfigPath, JSON.stringify(PROJECT_TSCONFIG, null, 4));

    const filePaths: string[] = [];

    for (const [sourceName, source] of Object.entries(sourcesByName))
    {
        const filePath = joinPath(projectPath, sourceName);

        await writeFixtureFile(filePath, source);
        filePaths.push(filePath);
    }

    return { tsconfigPath, filePaths };
}

describe("ClassNameReadScanner", () => {
    test("finds a read through a class, a variable holding one, constructor, a function, a string key, destructuring and an arrow function", async () => {
        const project = await writeProject({ "reads.ts": READS_SOURCE });

        const reads = new ClassNameReadScanner(project.tsconfigPath).scan(project.filePaths);

        expect(reads.map((read) => [read.line, read.expression])).toEqual([
            [4, "Widget.name"],
            [5, "widgetClass.name"],
            [6, "new Widget().constructor.name"],
            [7, "makeWidget.name"],
            [8, 'Widget["name"]'],
            [9, "{ name: byDestructuring } = Widget"],
            [10, "((): number => 1).name"],
        ]);
        expect(reads.every((read) => read.filePath === project.filePaths[0])).toBe(true);
    });

    test("passes over the name a column, a list's element, an error instance or a nested object carries, the one an error sets on itself among them", async () => {
        const project = await writeProject({ "data.ts": DATA_SOURCE });

        expect(new ClassNameReadScanner(project.tsconfigPath).scan(project.filePaths)).toEqual([]);
    });

    test("follows an import, judging a class by its declared type wherever it is read", async () => {
        const project = await writeProject({
            "widget.ts": "export class Widget {}",
            "reader.ts": ['import { Widget } from "./widget";', "export const imported = Widget.name;"].join("\n"),
        });

        const reads = new ClassNameReadScanner(project.tsconfigPath).scan(project.filePaths);

        expect(reads.map((read) => [read.filePath.endsWith("reader.ts"), read.line, read.expression])).toEqual([[true, 2, "Widget.name"]]);
    });

    test("follows an import the project's package.json declares for its own files, finding a read through it", async () => {
        await writeFixtureFile(joinPath(projectPath, "package.json"), JSON.stringify({ name: "widgets", imports: { "#widgets/*": "./*.ts" } }));

        const project = await writeProject({
            "widget.ts": "export class Widget {}",
            "reader.ts": ['import { Widget } from "#widgets/widget";', "export const imported = Widget.name;"].join("\n"),
        });

        const reads = new ClassNameReadScanner(project.tsconfigPath).scan(project.filePaths);

        expect(reads.map((read) => [read.filePath.endsWith("reader.ts"), read.line, read.expression])).toEqual([[true, 2, "Widget.name"]]);
    });

    test("fails naming an import that does not resolve, rather than reading its class as untyped and counting no read of its name", async () => {
        // The same import as the case above, with no package.json to declare it.
        const project = await writeProject({
            "widget.ts": "export class Widget {}",
            "reader.ts": ['import { Widget } from "#widgets/widget";', "export const imported = Widget.name;"].join("\n"),
        });
        const readerPath = joinPath(projectPath, "reader.ts");

        expect(() => new ClassNameReadScanner(project.tsconfigPath).scan(project.filePaths))
            .toThrow(`The scan cannot judge '${readerPath}': its import '#widgets/widget' does not resolve`);
    });

    test("accepts an import of a file that has no import or export of its own", async () => {
        const project = await writeProject({
            "side-effect.ts": "const sideEffectMarker = 1; void sideEffectMarker;",
            "reader.ts": ['import "./side-effect";', "export class Widget {}", "export const own = Widget.name;"].join("\n"),
        });

        const reads = new ClassNameReadScanner(project.tsconfigPath).scan([joinPath(projectPath, "reader.ts")]);

        expect(reads.map((read) => [read.line, read.expression])).toEqual([[3, "Widget.name"]]);
    });

    test("fails naming a file the program does not hold, rather than scanning nothing", async () => {
        const project = await writeProject({ "widget.ts": "export class Widget {}" });
        const missingPath = joinPath(projectPath, "missing.ts");

        expect(() => new ClassNameReadScanner(project.tsconfigPath).scan([missingPath])).toThrow(`The scan reached no source file at '${missingPath}'.`);
    });

    test("fails naming a tsconfig it cannot read", async () => {
        const missingTsconfig = joinPath(projectPath, "absent", "tsconfig.json");

        expect(() => new ClassNameReadScanner(missingTsconfig).scan([])).toThrow(`The scan cannot read its tsconfig '${missingTsconfig}'`);
    });
});
