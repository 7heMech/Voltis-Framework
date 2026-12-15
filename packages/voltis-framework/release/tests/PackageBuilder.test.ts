import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename as baseNameOf, dirname as dirnamePath, join as joinPath, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { TypeScriptLanguageServerClient } from "#voltis/modules/Testing/Internal/TypeScript/TypeScriptLanguageServerClient";
import { CompilerRun } from "../CompilerRun";
import { PackageArchive } from "../PackageArchive";
import { PackageBuilder } from "../PackageBuilder";

/**
 * The file a release publishes, built from the framework as it stands
 * and then used the way an installed application uses it. Nothing else
 * in the repository reads that file: every other test reads the source.
 * So this file pins what only the built package can show: what it holds,
 * its docs and its AI guidance among it, and what it leaves out, which
 * includes the contributors' own guidance, that its manifest leads to
 * files that are there, that an application made from the template
 * type-checks against it with stricter settings than the framework's own
 * while reading none of the framework's source, and that an editor still
 * reaches the source from an application's file.
 *
 * The package is built once, by the first case that needs it, and every
 * case reads that one build. The build runs the compiler over the whole
 * framework, so every case is slow-gated. A build refused for a file git
 * does not track is pinned in `UntrackedFileFinder.test.ts`, over a small
 * package of its own.
 */

type BuiltPackage = {
    /** The file the builder wrote. */
    readonly archiveFilePath: string;

    /** The file unpacked, as an install lays it out, with its dependencies linked in. */
    readonly publishedPackagePath: string;

    /** The same, with every source file under `src/` removed: only declarations are left to read. */
    readonly declarationsOnlyPackagePath: string;

    /** The repository's committed manifest, as it read before the build. */
    readonly committedManifestBeforeTheBuild: string;
};

type PublishedManifest = {
    readonly name: string;
    readonly version: string;
    readonly types: string;
    readonly exports: Readonly<Record<string, { readonly types: string; readonly default: string }>>;
    readonly imports: Readonly<Record<string, { readonly types: string; readonly default: string }>>;
};

const slowTest = test.skipIf(slowTestsEnabled() === false);
const PACKAGE_CASE_TIMEOUT_MS = 240_000;

const FRAMEWORK_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FRAMEWORK_NODE_MODULES = joinPath(FRAMEWORK_ROOT, "node_modules");
const REPOSITORY_ROOT = resolvePath(FRAMEWORK_ROOT, "..", "..");
const TEMPLATE_ROOT = joinPath(REPOSITORY_ROOT, "packages", "create-voltis", "template");
const COMMITTED_MANIFEST_PATH = joinPath(FRAMEWORK_ROOT, "package.json");

/** Settings an application may turn on that the framework's own source is not written to. */
const STRICTER_APPLICATION_SETTINGS = {
    noUncheckedIndexedAccess: true,
    noPropertyAccessFromIndexSignature: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: false,
};

/**
 * Browser code as an application writes it, for the front-end
 * type-check: it uses the client, and each expected error shows the
 * types it reads are the real ones, since an import that resolved to
 * nothing would make the line above it an unused expectation.
 */
const BROWSER_CODE = [
    "import { RequestFailedError, VoltisClient } from \"voltis/client\";",
    "import type { ClientResponse } from \"voltis/client\";",
    "",
    "// @ts-expect-error — server code cannot be imported by browser code, as a type or otherwise",
    "import type { Router } from \"voltis/http\";",
    "",
    "const client = new VoltisClient();",
    "",
    "export async function readWelcome(): Promise<ClientResponse<{ readonly message: string }>>",
    "{",
    "    return await client.get<{ readonly message: string }>(\"/data/welcome\");",
    "}",
    "",
    "export function isRefusal(failure: unknown): boolean",
    "{",
    "    return failure instanceof RequestFailedError;",
    "}",
    "",
    "// @ts-expect-error — the answer's data is typed, and holds no such field",
    "export const missingField = (await readWelcome()).data.nothingOfTheKind;",
    "",
].join("\n");

/** A Vite config's use of the plugin, as an application's `vite.config.ts` makes it. */
const VITE_PLUGIN_CODE = [
    "import { voltis } from \"voltis/vite\";",
    "",
    "export const plugin = voltis({ entries: [\"shared/resources/main.ts\"] });",
    "",
    "// @ts-expect-error — the plugin's options are typed: the entries are required",
    "export const pluginWithoutEntries = voltis({});",
    "",
].join("\n");

let workRoot: string | null = null;
let builtPackage: Promise<BuiltPackage> | null = null;

afterAll(async () =>
{
    if (workRoot !== null)
    {
        await rm(workRoot, { recursive: true, force: true });
    }
});

/** The one build every case reads, started by the first case that asks for it. */
function buildOnce(): Promise<BuiltPackage>
{
    builtPackage ??= buildAndUnpack();

    return builtPackage;
}

async function buildAndUnpack(): Promise<BuiltPackage>
{
    const temporaryRoot = await realpath(await mkdtemp(joinPath(tmpdir(), "voltis-release-package-builder-")));

    workRoot = temporaryRoot;

    const committedManifestBeforeTheBuild = readFileSync(COMMITTED_MANIFEST_PATH, "utf-8");
    const buildResult = await new PackageBuilder({
        packageRootPath: FRAMEWORK_ROOT,
        declarations: { kind: "built-from-source", nodeModulesPath: FRAMEWORK_NODE_MODULES },
        licenceFilePath: joinPath(REPOSITORY_ROOT, "LICENSE"),
        destinationDirectoryPath: joinPath(temporaryRoot, "built"),
    }).build();

    if (buildResult.outcome === "untracked-files-packed")
    {
        throw new Error(`The package was not built: git does not track these packed files:\n${buildResult.untrackedFiles.join("\n")}`);
    }

    if (buildResult.outcome === "declarations-not-built")
    {
        throw new Error(`The package was not built:\n${buildResult.diagnostics.join("\n")}`);
    }

    const publishedPackagePath = joinPath(temporaryRoot, "published");
    const declarationsOnlyPackagePath = joinPath(temporaryRoot, "declarations-only");

    await unpackAsInstalled(buildResult.archiveFilePath, publishedPackagePath);
    await unpackAsInstalled(buildResult.archiveFilePath, declarationsOnlyPackagePath);
    await removeSourceFilesFrom(declarationsOnlyPackagePath);

    return {
        archiveFilePath: buildResult.archiveFilePath,
        publishedPackagePath: publishedPackagePath,
        declarationsOnlyPackagePath: declarationsOnlyPackagePath,
        committedManifestBeforeTheBuild: committedManifestBeforeTheBuild,
    };
}

/**
 * Unpack the built file, and link the framework's dependencies beside
 * it. An install puts a package's dependencies where the package's
 * files find them, which a bare unpack does not.
 */
async function unpackAsInstalled(archiveFilePath: string, packagePath: string): Promise<void>
{
    await PackageArchive.unpackInto(archiveFilePath, packagePath);
    await symlink(FRAMEWORK_NODE_MODULES, joinPath(packagePath, "node_modules"), "dir");
}

/**
 * Remove every source file under the package's `src/`, keeping the
 * declaration files written by hand there. A type-check that passes
 * against what is left read no framework source: there is none to read.
 */
async function removeSourceFilesFrom(packagePath: string): Promise<void>
{
    const sourceFiles = filesUnder(joinPath(packagePath, "src"))
        .filter((relativePath) => relativePath.endsWith(".ts") && relativePath.endsWith(".d.ts") === false);

    await Promise.all(sourceFiles.map((relativePath) => rm(joinPath(packagePath, "src", relativePath))));
}

/** Every file under `directoryPath`, by its path from that folder, with `/` between its parts. */
function filesUnder(directoryPath: string): string[]
{
    return readdirSync(directoryPath, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => joinPath(entry.parentPath, entry.name).slice(directoryPath.length + 1).split("\\").join("/"));
}

/**
 * Every file the built file holds, by its path from the package's
 * folder. The dependencies are linked in after the unpack, so that link
 * is not one of them.
 */
function packagedFilesOf(packagePath: string): string[]
{
    return readdirSync(packagePath, { withFileTypes: true }).flatMap((topLevelEntry) =>
    {
        if (topLevelEntry.isSymbolicLink())
        {
            return [];
        }

        if (topLevelEntry.isDirectory() === false)
        {
            return [topLevelEntry.name];
        }

        return filesUnder(joinPath(packagePath, topLevelEntry.name))
            .map((relativePath) => `${topLevelEntry.name}/${relativePath}`);
    });
}

function publishedManifestOf(packagePath: string): PublishedManifest
{
    return JSON.parse(readFileSync(joinPath(packagePath, "package.json"), "utf-8")) as PublishedManifest;
}

/**
 * An application made from the template, with the package at
 * `packagePath` installed as `voltis`: the template's own files and
 * tsconfig files, unchanged, and the types an install would bring.
 */
async function installApplicationAgainst(packagePath: string, applicationName: string): Promise<string>
{
    const applicationRoot = joinPath(dirnamePath(packagePath), applicationName);

    await cp(TEMPLATE_ROOT, applicationRoot, {
        recursive: true,
        filter: (sourcePath) => baseNameOf(sourcePath) !== "node_modules",
    });
    await mkdir(joinPath(applicationRoot, "node_modules"));
    await symlink(packagePath, joinPath(applicationRoot, "node_modules", "voltis"), "dir");
    await symlink(joinPath(FRAMEWORK_NODE_MODULES, "@types"), joinPath(applicationRoot, "node_modules", "@types"), "dir");
    await symlink(joinPath(FRAMEWORK_NODE_MODULES, "vite"), joinPath(applicationRoot, "node_modules", "vite"), "dir");

    return applicationRoot;
}

async function writeApplicationFile(applicationRoot: string, relativePath: string, contents: string): Promise<string>
{
    const absolutePath = joinPath(applicationRoot, relativePath);

    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");

    return absolutePath;
}

describe("PackageBuilder", () =>
{
    describe("the file it builds", () =>
    {
        slowTest("is named for the package and its version, in the destination folder", async () =>
        {
            const built = await buildOnce();
            const manifest = publishedManifestOf(built.publishedPackagePath);

            expect(baseNameOf(built.archiveFilePath)).toBe(`${manifest.name}-${manifest.version}.tgz`);
            expect(baseNameOf(dirnamePath(built.archiveFilePath))).toBe("built");
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("holds the source, the declarations, the command, the docs, the tsconfig, the readme and the licence", async () =>
        {
            const built = await buildOnce();

            for (const expectedFile of [
                "package.json",
                "README.md",
                "LICENSE",
                "tsconfig.json",
                "bin/voltis.ts",
                "docs/README.md",
                "src/main.ts",
                "dist/types/main.d.ts",
                "dist/types/main.d.ts.map",
                "src/modules/View/Vite/FrontEndTypeCheck/client.d.ts",
            ])
            {
                expect(existsSync(joinPath(built.publishedPackagePath, expectedFile))).toBe(true);
            }
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("holds every docs page, so an AI agent in an application can read them where the package is installed", async () =>
        {
            const built = await buildOnce();
            const pagesInTheRepository = filesUnder(joinPath(FRAMEWORK_ROOT, "docs"))
                .filter((relativePath) => relativePath.endsWith(".md"))
                .sort();
            const pagesInThePackage = filesUnder(joinPath(built.publishedPackagePath, "docs"))
                .filter((relativePath) => relativePath.endsWith(".md"))
                .sort();

            // A listing that found no pages would pass this for the wrong reason.
            expect(pagesInTheRepository).toContain("getting-started/quick-start.md");
            expect(pagesInThePackage).toEqual(pagesInTheRepository);
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("holds no test, no test helper, no release tooling and no second tsconfig", async () =>
        {
            const built = await buildOnce();

            const packagedFiles = packagedFilesOf(built.publishedPackagePath);
            const unwantedFiles = packagedFiles.filter((packagedFile) =>
                packagedFile.includes("/tests/")
                || packagedFile.includes(".test.")
                || packagedFile.includes("/modules/Testing/")
                || packagedFile.startsWith("release/")
                || packagedFile.startsWith("tests/")
                || packagedFile.endsWith("tsconfig.test-changed.json")
                || packagedFile.endsWith(".tsbuildinfo"));

            // A listing that found no source would pass this for the wrong reason.
            expect(packagedFiles).toContain("src/modules/Http/main.ts");
            expect(unwantedFiles).toEqual([]);
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("holds the AI guidance for app builders, the entry and every rule file, where an app's CLAUDE.md imports them", async () =>
        {
            const built = await buildOnce();
            const ruleFilesInTheRepository = filesUnder(joinPath(FRAMEWORK_ROOT, "agents", "rules")).sort();
            const ruleFilesInThePackage = filesUnder(joinPath(built.publishedPackagePath, "agents", "rules")).sort();

            // A listing that found no rule files would pass this for the wrong reason.
            expect(ruleFilesInTheRepository).toContain("voltis-app-structure.md");
            expect(existsSync(joinPath(built.publishedPackagePath, "agents", "README.md"))).toBe(true);
            expect(ruleFilesInThePackage).toEqual(ruleFilesInTheRepository);
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("holds no guidance written for the framework's contributors, which an app's agent could take as its own instructions", async () =>
        {
            const built = await buildOnce();
            const contributorGuidance = packagedFilesOf(built.publishedPackagePath).filter((packagedFile) =>
                packagedFile.startsWith("agents/") === false
                && (baseNameOf(packagedFile) === "CLAUDE.md"
                    || baseNameOf(packagedFile) === "AGENTS.md"
                    || packagedFile.split("/").includes(".claude")));

            // The repository keeps guidance of that kind beside the source this package ships.
            expect(existsSync(joinPath(FRAMEWORK_ROOT, "src", "modules", "Database", "CLAUDE.md"))).toBe(true);
            expect(contributorGuidance).toEqual([]);
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("leaves the repository's own package.json as it was, and no declarations folder beside the source", async () =>
        {
            const built = await buildOnce();

            expect(readFileSync(COMMITTED_MANIFEST_PATH, "utf-8")).toBe(built.committedManifestBeforeTheBuild);
            expect(existsSync(joinPath(FRAMEWORK_ROOT, "dist", "types"))).toBe(false);
        }, PACKAGE_CASE_TIMEOUT_MS);
    });

    describe("its manifest", () =>
    {
        slowTest("every exported path names a declaration and a source file that are both in the package", async () =>
        {
            const built = await buildOnce();
            const manifest = publishedManifestOf(built.publishedPackagePath);
            const exportedPaths = Object.entries(manifest.exports);
            const entriesWithMissingFiles = exportedPaths
                .filter(([, target]) => existsSync(joinPath(built.publishedPackagePath, target.types)) === false
                    || existsSync(joinPath(built.publishedPackagePath, target.default)) === false)
                .map(([exportedPath]) => exportedPath);

            expect(exportedPaths.map(([exportedPath]) => exportedPath)).toContain("./http");
            expect(entriesWithMissingFiles).toEqual([]);
            expect(existsSync(joinPath(built.publishedPackagePath, manifest.types))).toBe(true);
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("the private import pattern leads to a declaration and a source file for a path under it", async () =>
        {
            const built = await buildOnce();
            const privateImports = publishedManifestOf(built.publishedPackagePath).imports["#voltis/*"];

            expect(privateImports).toEqual({ types: "./dist/types/*.d.ts", default: "./src/*.ts" });
            expect(existsSync(joinPath(built.publishedPackagePath, "dist/types/modules/Http/main.d.ts"))).toBe(true);
            expect(existsSync(joinPath(built.publishedPackagePath, "src/modules/Http/main.ts"))).toBe(true);
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("every declaration map names a source file that is in the package, so an editor can follow it", async () =>
        {
            const built = await buildOnce();
            const declarationsPath = joinPath(built.publishedPackagePath, "dist", "types");
            const declarationMaps = filesUnder(declarationsPath).filter((relativePath) => relativePath.endsWith(".d.ts.map"));
            const mapsWithoutTheirSource = declarationMaps.filter((relativePath) =>
            {
                const mapPath = joinPath(declarationsPath, relativePath);
                const mappedSources = (JSON.parse(readFileSync(mapPath, "utf-8")) as { readonly sources: readonly string[] }).sources;

                return mappedSources.length !== 1
                    || resolvePath(dirnamePath(mapPath), mappedSources[0] ?? "") !== joinPath(
                        built.publishedPackagePath, "src", relativePath.replace(/\.d\.ts\.map$/u, ".ts")
                    )
                    || existsSync(resolvePath(dirnamePath(mapPath), mappedSources[0] ?? "")) === false;
            });

            // One map for each declaration the build wrote.
            expect(declarationMaps.length).toBeGreaterThan(2_000);
            expect(mapsWithoutTheirSource).toEqual([]);
        }, PACKAGE_CASE_TIMEOUT_MS);
    });

    describe("an application made from the template, with the package installed", () =>
    {
        slowTest("type-checks its server with stricter settings turned on, against a package that holds no source to read", async () =>
        {
            const built = await buildOnce();
            const applicationRoot = await installApplicationAgainst(built.declarationsOnlyPackagePath, "server-application");
            const stricterProjectPath = await writeApplicationFile(applicationRoot, "tsconfig.stricter.json", JSON.stringify({
                extends: "./tsconfig.server.json",
                compilerOptions: STRICTER_APPLICATION_SETTINGS,
            }));

            // The package the application reads has no source left in it.
            expect(existsSync(joinPath(built.declarationsOnlyPackagePath, "src/modules/Http/main.ts"))).toBe(false);
            expect(await new CompilerRun(FRAMEWORK_NODE_MODULES).run(stricterProjectPath)).toEqual({ outcome: "succeeded" });
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("type-checks browser code that uses the client and the Vite plugin, under the template's own front-end settings, against the same package", async () =>
        {
            const built = await buildOnce();
            const applicationRoot = await installApplicationAgainst(built.declarationsOnlyPackagePath, "front-end-application");

            await writeApplicationFile(applicationRoot, "browser-check/resources/uses-client.ts", BROWSER_CODE);
            await writeApplicationFile(applicationRoot, "browser-check/vite-plugin.ts", VITE_PLUGIN_CODE);

            // The template's front-end settings and paths, over these two
            // files alone: its own pages import Vue, which is not installed here.
            const browserProjectPath = await writeApplicationFile(applicationRoot, "tsconfig.browser-check.json", JSON.stringify({
                extends: "./tsconfig.resources.json",
                include: ["browser-check/**/*.ts"],
            }));

            expect(await new CompilerRun(FRAMEWORK_NODE_MODULES).run(browserProjectPath)).toEqual({ outcome: "succeeded" });
        }, PACKAGE_CASE_TIMEOUT_MS);

        slowTest("in an editor, go to definition on a framework class leads to its source file in the package, which shows no errors there", async () =>
        {
            const built = await buildOnce();
            const applicationRoot = await installApplicationAgainst(built.publishedPackagePath, "editor-application");
            const controllerFile = joinPath(applicationRoot, "modules/Welcome/Interface/Controllers/WelcomeController.ts");
            const controllerLines = readFileSync(controllerFile, "utf-8").split("\n");
            const importLineIndex = controllerLines.findIndex((line) => line.includes("from 'voltis/http'"));
            const controllerColumn = (controllerLines[importLineIndex] ?? "").indexOf("Controller") + 1;
            const editor = TypeScriptLanguageServerClient.start(applicationRoot);

            try
            {
                // The template's controller imports `Controller` from voltis/http.
                expect(importLineIndex).toBeGreaterThanOrEqual(0);
                expect(controllerColumn).toBeGreaterThan(0);

                const definitionFiles = await editor.definitionFilesAt(controllerFile, importLineIndex + 1, controllerColumn);

                expect(definitionFiles).toHaveLength(1);
                expect(definitionFiles[0]).toStartWith(joinPath(built.publishedPackagePath, "src") + "/");
                expect(definitionFiles[0]).toEndWith("/Controller.ts");
                expect(await editor.typeErrorsIn(definitionFiles[0] ?? "")).toEqual([]);
            }
            finally
            {
                await editor.stop();
            }
        }, PACKAGE_CASE_TIMEOUT_MS);
    });
});
