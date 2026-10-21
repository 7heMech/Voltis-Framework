import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The import graph the boundary tests prove their seams with. Each case
 * writes a small framework package to a temp directory — a
 * `package.json` with its entry points and a `src/modules` tree — so
 * the edges a file has are exactly the ones the case wrote. The edge
 * rules are the whole point: an erased `import type` counted as an
 * edge would fail a clean seam, and a value import missed would pass a
 * cycle.
 */

let frameworkRoot: string;

async function writeFixtureFile(relativePath: string, contents: string): Promise<void>
{
    const absolutePath = join(frameworkRoot, relativePath);

    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

function moduleFile(modulesRelativePath: string): string
{
    return join(frameworkRoot, "src", "modules", modulesRelativePath);
}

beforeEach(async () => {
    frameworkRoot = await mkdtemp(join(tmpdir(), "voltis-import-graph-"));

    await writeFixtureFile("package.json", JSON.stringify({ name: "voltis", exports: { "./widgets": "./src/modules/Widgets/main.ts" } }));
});

afterEach(async () => {
    await rm(frameworkRoot, { recursive: true, force: true });
});

describe("RuntimeImportGraph", () => {
    describe("which statements are runtime edges", () => {
        test("a value import, a re-export and a side-effect import are edges; an import type and an all-type clause are not", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", [
                'import { Loaded } from "@voltis/modules/B/Loaded";',
                'export { Passed } from "@voltis/modules/B/Passed";',
                'import "@voltis/modules/B/SideEffect";',
                'import type { Erased } from "@voltis/modules/B/Erased";',
                'import { type AlsoErased, type Renamed as Other } from "@voltis/modules/B/AlsoErased";',
                'export type { ExportedType } from "@voltis/modules/B/ExportedType";',
            ].join("\n"));

            const graph = new RuntimeImportGraph(frameworkRoot);

            expect(graph.runtimeSpecifiersOf(moduleFile("A/Start.ts")).toSorted()).toEqual([
                "@voltis/modules/B/Loaded",
                "@voltis/modules/B/Passed",
                "@voltis/modules/B/SideEffect",
            ]);
            expect(graph.importsOf(moduleFile("A/Start.ts")).filter((statement) => statement.isTypeOnly).map((statement) => statement.specifier).toSorted()).toEqual([
                "@voltis/modules/B/AlsoErased",
                "@voltis/modules/B/Erased",
                "@voltis/modules/B/ExportedType",
            ]);
        });

        test("a braced clause with one value name among type names is an edge — the value loads the file", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", 'import { type Shape, Loaded } from "@voltis/modules/B/Mixed";\n');

            expect(new RuntimeImportGraph(frameworkRoot).runtimeSpecifiersOf(moduleFile("A/Start.ts"))).toEqual(["@voltis/modules/B/Mixed"]);
        });

        test("a dynamic import() is no statement the graph reads, so no boundary scan can vouch for a file loaded that way", async () => {
            // The blind spot is the graph's, by design: it reads static
            // statements only. A seam that loads a module lazily needs
            // its own guard.
            await writeFixtureFile("src/modules/A/Start.ts", [
                'const lateModule = await import("@voltis/modules/B/Late");',
                'export const loadLazily = () => import("./Lazy");',
            ].join("\n"));

            const graph = new RuntimeImportGraph(frameworkRoot);

            expect(graph.importsOf(moduleFile("A/Start.ts"))).toEqual([]);
            expect(graph.runtimeClosureOf(moduleFile("A/Start.ts"))).toEqual(["A/Start.ts"]);
        });
    });

    describe("resolving a specifier", () => {
        test("a modules specifier, a relative path and a package entry point each resolve to the file they load", async () => {
            await writeFixtureFile("src/modules/B/Loaded.ts", "export class Loaded {}\n");
            await writeFixtureFile("src/modules/A/Sibling/index.ts", "export class Sibling {}\n");
            await writeFixtureFile("src/modules/Widgets/main.ts", "export class Widget {}\n");
            await writeFixtureFile("src/modules/A/Start.ts", "");

            const graph = new RuntimeImportGraph(frameworkRoot);
            const start = moduleFile("A/Start.ts");

            expect(graph.resolve("@voltis/modules/B/Loaded", start)).toBe(moduleFile("B/Loaded.ts"));
            expect(graph.resolve("./Sibling", start)).toBe(moduleFile("A/Sibling/index.ts"));
            expect(graph.resolve("voltis/widgets", start)).toBe(moduleFile("Widgets/main.ts"));
        });

        test("a package outside the framework has no edge", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", "");

            const graph = new RuntimeImportGraph(frameworkRoot);

            expect([graph.resolve("node:fs", moduleFile("A/Start.ts")), graph.resolve("pg", moduleFile("A/Start.ts"))]).toEqual([null, null]);
        });

        test("a framework specifier that names no file fails loud, naming the specifier and the file", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", "");

            expect(() => new RuntimeImportGraph(frameworkRoot).resolve("@voltis/modules/B/Missing", moduleFile("A/Start.ts")))
                .toThrow("'@voltis/modules/B/Missing' in A/Start.ts resolves to no file");
        });

        test("an entry point the package does not export fails loud", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", "");

            expect(() => new RuntimeImportGraph(frameworkRoot).resolve("voltis/gadgets", moduleFile("A/Start.ts")))
                .toThrow("'voltis/gadgets' in A/Start.ts names no entry in the package exports");
        });
    });

    describe("walking the graph", () => {
        test("the closure follows runtime edges through every file and stops at an erased one", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", 'import { Middle } from "@voltis/modules/B/Middle";\nimport type { Never } from "@voltis/modules/C/Never";\n');
            await writeFixtureFile("src/modules/B/Middle.ts", 'import { End } from "./End";\n');
            await writeFixtureFile("src/modules/B/End.ts", "export class End {}\n");
            await writeFixtureFile("src/modules/C/Never.ts", 'import { Middle } from "@voltis/modules/B/Middle";\n');

            expect(new RuntimeImportGraph(frameworkRoot).runtimeClosureOf(moduleFile("A/Start.ts"))).toEqual(["A/Start.ts", "B/End.ts", "B/Middle.ts"]);
        });

        test("the shortest path to a target is the chain of imports that reaches it, and null when none does", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", 'import { Long } from "@voltis/modules/B/Long";\nimport { Short } from "@voltis/modules/B/Short";\n');
            await writeFixtureFile("src/modules/B/Long.ts", 'import { Hop } from "@voltis/modules/B/Hop";\n');
            await writeFixtureFile("src/modules/B/Hop.ts", 'import { Target } from "@voltis/modules/C/Target";\n');
            await writeFixtureFile("src/modules/B/Short.ts", 'import { Target } from "@voltis/modules/C/Target";\n');
            await writeFixtureFile("src/modules/C/Target.ts", "export class Target {}\n");

            const graph = new RuntimeImportGraph(frameworkRoot);

            expect(graph.shortestRuntimePath(moduleFile("A/Start.ts"), (path) => path.startsWith("C/"))).toEqual(["A/Start.ts", "B/Short.ts", "C/Target.ts"]);
            expect(graph.shortestRuntimePath(moduleFile("A/Start.ts"), (path) => path.startsWith("D/"))).toBeNull();
        });

        test("a cycle ends the walk instead of looping", async () => {
            await writeFixtureFile("src/modules/A/Start.ts", 'import { Back } from "@voltis/modules/B/Back";\n');
            await writeFixtureFile("src/modules/B/Back.ts", 'import { Start } from "@voltis/modules/A/Start";\n');

            expect(new RuntimeImportGraph(frameworkRoot).runtimeClosureOf(moduleFile("A/Start.ts"))).toEqual(["A/Start.ts", "B/Back.ts"]);
        });
    });

    describe("the files a module ships", () => {
        test("are its .ts files outside every tests directory, declaration files left out", async () => {
            await writeFixtureFile("src/modules/A/Shipped.ts", "");
            await writeFixtureFile("src/modules/A/Nested/Deeper.ts", "");
            await writeFixtureFile("src/modules/A/Shape.d.ts", "");
            await writeFixtureFile("src/modules/A/tests/Unit/Shipped.test.ts", "");
            await writeFixtureFile("src/modules/A/notes.md", "");

            const graph = new RuntimeImportGraph(frameworkRoot);

            expect(graph.sourceFilesUnder(moduleFile("A")).map((filePath) => graph.relativeToModules(filePath)).toSorted())
                .toEqual(["A/Nested/Deeper.ts", "A/Shipped.ts"]);
        });
    });

    test("ofFramework() reads this framework package", () => {
        const graph = RuntimeImportGraph.ofFramework();

        expect(graph.sourceFilesUnder(join(graph.modulesRoot, "Testing", "Internal", "Boundaries")).map((filePath) => graph.relativeToModules(filePath)))
            .toContain("Testing/Internal/Boundaries/RuntimeImportGraph.ts");
    });
});
