import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { DeclarationBuild } from "../DeclarationBuild";
import type { CompilerRunResult } from "../Types/CompilerRunResult";

/**
 * The declaration build, run with the real compiler over a small
 * package written for each case. The declarations it writes are what an
 * installed application's type-check and editor read, so this file
 * pins what a release depends on: a declaration and its map for each
 * source file, doc comments kept, the excluded source left out, a
 * source error failing the build, and nothing written into the
 * package's own folder. Every case runs the compiler, so every case is
 * slow-gated.
 */

type DeclarationMap = {
    readonly sources: readonly string[];
};

const slowTest = test.skipIf(slowTestsEnabled() === false);
const COMPILER_CASE_TIMEOUT_MS = 60_000;
const FRAMEWORK_NODE_MODULES = fileURLToPath(new URL("../../node_modules", import.meta.url));

const SAMPLE_MANIFEST = JSON.stringify({
    name: "sample",
    type: "module",
    imports: { "#sample/*": "./src/*.ts" },
    exports: { ".": "./src/main.ts" },
});

const SAMPLE_TSCONFIG = JSON.stringify({
    compilerOptions: {
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        strict: true,
        noEmit: true,
        removeComments: true,
        types: [],
    },
});

const GREETER_SOURCE = [
    "/**",
    " * Greets a guest by name.",
    " */",
    "export class Greeter",
    "{",
    "    public greet(guestName: string): string",
    "    {",
    "        return `Hello ${guestName}`;",
    "    }",
    "}",
    "",
].join("\n");

/**
 * A file the build must leave out: it does not type-check, so a build
 * that read it would fail.
 */
const EXCLUDED_TEST_SOURCE = "export const guestCount: number = \"not a number\";\n";

let temporaryRoots: string[] = [];

afterEach(async () =>
{
    await Promise.all(temporaryRoots.map((temporaryRoot) => rm(temporaryRoot, { recursive: true, force: true })));
    temporaryRoots = [];
});

async function createTemporaryRoot(): Promise<string>
{
    const temporaryRoot = await realpath(await mkdtemp(joinPath(tmpdir(), "voltis-release-declaration-build-")));

    temporaryRoots.push(temporaryRoot);

    return temporaryRoot;
}

async function writeSamplePackage(sourceFilesByRelativePath: Readonly<Record<string, string>>): Promise<string>
{
    const packageRoot = joinPath(await createTemporaryRoot(), "package");
    const filesByRelativePath: Record<string, string> = {
        "package.json": SAMPLE_MANIFEST,
        "tsconfig.json": SAMPLE_TSCONFIG,
        ...sourceFilesByRelativePath,
    };

    for (const [relativePath, contents] of Object.entries(filesByRelativePath))
    {
        const absolutePath = joinPath(packageRoot, relativePath);

        await mkdir(dirnamePath(absolutePath), { recursive: true });
        await writeFile(absolutePath, contents, "utf-8");
    }

    return packageRoot;
}

async function buildDeclarationsOf(packageRoot: string, outputDirectory: string): Promise<CompilerRunResult>
{
    return new DeclarationBuild({
        packageRootPath: packageRoot,
        outputDirectoryPath: outputDirectory,
        nodeModulesPath: FRAMEWORK_NODE_MODULES,
        excludedSourceGlobs: ["src/**/tests/**/*.ts"],
    }).build();
}

describe("DeclarationBuild", () =>
{
    slowTest("writes a declaration for a source file, laid out as src/ is, with its doc comment kept", async () =>
    {
        const packageRoot = await writeSamplePackage({ "src/modules/Greeting/Greeter.ts": GREETER_SOURCE });
        const outputDirectory = joinPath(await createTemporaryRoot(), "declarations");

        const result = await buildDeclarationsOf(packageRoot, outputDirectory);

        expect(result).toEqual({ outcome: "succeeded" });

        const declaration = readFileSync(joinPath(outputDirectory, "modules", "Greeting", "Greeter.d.ts"), "utf-8");

        expect(declaration).toContain("export declare class Greeter");
        expect(declaration).toContain("greet(guestName: string): string;");
        // The package's own tsconfig removes comments. The build keeps
        // them, since a declaration is where an editor reads them from.
        expect(declaration).toContain("Greets a guest by name.");
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("writes a declaration map beside the declaration, naming the source file it came from", async () =>
    {
        const packageRoot = await writeSamplePackage({ "src/modules/Greeting/Greeter.ts": GREETER_SOURCE });
        const outputDirectory = joinPath(await createTemporaryRoot(), "declarations");

        await buildDeclarationsOf(packageRoot, outputDirectory);

        const mapPath = joinPath(outputDirectory, "modules", "Greeting", "Greeter.d.ts.map");
        const declarationMap = JSON.parse(readFileSync(mapPath, "utf-8")) as DeclarationMap;

        expect(declarationMap.sources).toHaveLength(1);
        expect(resolvePath(dirnamePath(mapPath), declarationMap.sources[0] ?? "")).toBe(
            joinPath(packageRoot, "src", "modules", "Greeting", "Greeter.ts")
        );
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("leaves out the source its excluded globs name, so a file there is neither built nor checked", async () =>
    {
        const packageRoot = await writeSamplePackage({
            "src/modules/Greeting/Greeter.ts": GREETER_SOURCE,
            "src/modules/Greeting/tests/Unit/Greeter.test.ts": EXCLUDED_TEST_SOURCE,
        });
        const outputDirectory = joinPath(await createTemporaryRoot(), "declarations");

        const result = await buildDeclarationsOf(packageRoot, outputDirectory);

        expect(result).toEqual({ outcome: "succeeded" });
        expect(existsSync(joinPath(outputDirectory, "modules", "Greeting", "Greeter.d.ts"))).toBe(true);
        expect(existsSync(joinPath(outputDirectory, "modules", "Greeting", "tests"))).toBe(false);
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("a type error in the source it builds fails the build, with the compiler's line naming the file", async () =>
    {
        const packageRoot = await writeSamplePackage({
            "src/modules/Greeting/Greeter.ts": GREETER_SOURCE,
            "src/modules/Greeting/GuestCount.ts": EXCLUDED_TEST_SOURCE,
        });
        const outputDirectory = joinPath(await createTemporaryRoot(), "declarations");

        const result = await buildDeclarationsOf(packageRoot, outputDirectory);

        if (result.outcome !== "failed")
        {
            throw new Error("The build succeeded over source that does not type-check.");
        }

        expect(result.diagnostics.some(
            (diagnostic) => diagnostic.includes("GuestCount.ts") && diagnostic.includes("error TS2322")
        )).toBe(true);
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("a source file importing a file the build cannot find fails the build", async () =>
    {
        const packageRoot = await writeSamplePackage({
            "src/modules/Greeting/Welcome.ts": "export { Greeter } from \"#sample/modules/Greeting/Greeter\";\n",
        });
        const outputDirectory = joinPath(await createTemporaryRoot(), "declarations");

        const result = await buildDeclarationsOf(packageRoot, outputDirectory);

        if (result.outcome !== "failed")
        {
            throw new Error("The build succeeded though the source imports a file that is not there.");
        }

        expect(result.diagnostics.some(
            (diagnostic) => diagnostic.includes("Welcome.ts") && diagnostic.includes("error TS2307")
        )).toBe(true);
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("writes nothing into the package's own folder", async () =>
    {
        const packageRoot = await writeSamplePackage({ "src/modules/Greeting/Greeter.ts": GREETER_SOURCE });
        const outputDirectory = joinPath(await createTemporaryRoot(), "declarations");
        const filesBeforeTheBuild = readdirSync(packageRoot, { recursive: true }).map(String).sort();

        await buildDeclarationsOf(packageRoot, outputDirectory);

        expect(readdirSync(packageRoot, { recursive: true }).map(String).sort()).toEqual(filesBeforeTheBuild);
    }, COMPILER_CASE_TIMEOUT_MS);
});
