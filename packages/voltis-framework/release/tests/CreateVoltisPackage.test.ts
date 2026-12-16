import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename as baseNameOf, join as joinPath, relative as relativePath, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { PackageArchive } from "../PackageArchive";
import { PackageBuilder } from "../PackageBuilder";
import { PackageBuildRecord } from "../PackageBuildRecord";

/**
 * The file a release publishes for `create-voltis`, built as
 * `bun run build:package` builds it, from the repository's own folder.
 * The command copies the starter from that file, so the file must hold
 * the starter exactly as git tracks it, its dotfiles and empty folders'
 * `.gitkeep` files included, and nothing of the repository's own: no
 * tests, no tsconfig, no lockfile. Its manifest is published as it is
 * committed, since nothing imports the command and so it ships no
 * declarations. The last case installs the file into an empty folder
 * and runs the command it installs, as `bun create voltis` does.
 */

type UnpackedPackage = {
    /** The file the builder wrote. */
    readonly archiveFilePath: string;

    /** The file unpacked, so that its `package.json` sits at this folder's top. */
    readonly unpackedPath: string;
};

const slowTest = test.skipIf(slowTestsEnabled() === false);
const INSTALL_CASE_TIMEOUT_MS = 60_000;

const REPOSITORY_ROOT = resolvePath(fileURLToPath(new URL("../../../../", import.meta.url)));
const CREATE_VOLTIS_ROOT = joinPath(REPOSITORY_ROOT, "packages", "create-voltis");
const COMMITTED_VERSION = (JSON.parse(readFileSync(joinPath(CREATE_VOLTIS_ROOT, "package.json"), "utf-8")) as { readonly version: string }).version;

TemporaryFolders.installTeardown();
SubprocessApp.installTeardown();

/** A builder of `create-voltis`, as `PackageBuilder.forCreateVoltis()` makes one, writing into a folder of the case's own. */
function builderWritingInto(destinationDirectoryPath: string): PackageBuilder
{
    return new PackageBuilder({
        packageRootPath: CREATE_VOLTIS_ROOT,
        declarations: { kind: "none" },
        licenceFilePath: joinPath(REPOSITORY_ROOT, "LICENSE"),
        destinationDirectoryPath: destinationDirectoryPath,
    });
}

async function buildAndUnpack(): Promise<UnpackedPackage>
{
    const workRoot = await TemporaryFolders.create("voltis-release-create-voltis-");
    const buildResult = await builderWritingInto(joinPath(workRoot, "built")).build();

    if (buildResult.outcome !== "built")
    {
        throw new Error(`The create-voltis package was not built: ${JSON.stringify(buildResult)}`);
    }

    const unpackedPath = joinPath(workRoot, "unpacked");

    await PackageArchive.unpackInto(buildResult.archiveFilePath, unpackedPath);

    return { archiveFilePath: buildResult.archiveFilePath, unpackedPath: unpackedPath };
}

/** Every file the unpacked package holds, by its path from the package's folder, sorted. */
function packedFilesIn(unpackedPath: string): string[]
{
    return readdirSync(unpackedPath, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relativePath(unpackedPath, joinPath(entry.parentPath, entry.name)))
        .sort();
}

/** The files git tracks under the package's `template/` folder, by their path from the package's folder, sorted. */
function trackedTemplateFiles(): string[]
{
    const gitRun = Bun.spawnSync(["git", "ls-files", "-z", "template"], { cwd: CREATE_VOLTIS_ROOT, stdout: "pipe", stderr: "pipe" });

    if (gitRun.exitCode !== 0)
    {
        throw new Error(`git could not list the starter's files: ${gitRun.stderr.toString()}`);
    }

    return gitRun.stdout.toString().split("\0").filter((trackedPath) => trackedPath.length > 0).sort();
}

describe("the create-voltis file", () =>
{
    test("is named for the package and its version", async () =>
    {
        const built = await buildAndUnpack();

        expect(baseNameOf(built.archiveFilePath)).toBe(`create-voltis-${COMMITTED_VERSION}.tgz`);
    });

    test("holds the starter exactly as git tracks it, its ignore file, .env.example and every .gitkeep included", async () =>
    {
        const built = await buildAndUnpack();
        const packedTemplateFiles = packedFilesIn(built.unpackedPath).filter((packedFile) => packedFile.startsWith("template/"));
        const trackedFiles = trackedTemplateFiles();

        // A listing that found none of these would pass for the wrong reason.
        expect(trackedFiles).toEqual(expect.arrayContaining([
            "template/gitignore",
            "template/.env.example",
            "template/storage/logs/.gitkeep",
            "template/package.json",
        ]));
        expect(packedTemplateFiles).toEqual(trackedFiles);
        expect(packedTemplateFiles).not.toContain("template/.gitignore");
    });

    test("holds the command, its source, its manifest and the licence, and no test, tsconfig or lockfile", async () =>
    {
        const built = await buildAndUnpack();
        const packedFiles = packedFilesIn(built.unpackedPath);
        const filesOfTheRepository = packedFiles.filter((packedFile) =>
            packedFile.startsWith("tests/")
            || packedFile.startsWith("dist/")
            || packedFile.includes(".test.")
            || (baseNameOf(packedFile) === "tsconfig.json" && packedFile.startsWith("template/") === false)
            || baseNameOf(packedFile) === "bun.lock");

        expect(packedFiles).toEqual(expect.arrayContaining([
            "package.json",
            "LICENSE",
            "bin/create-voltis.ts",
            "src/CreateVoltisCommand.ts",
            "src/TemplateCopier.ts",
        ]));
        expect(filesOfTheRepository).toEqual([]);
    });

    test("carries its manifest as the repository commits it, since it ships no declarations", async () =>
    {
        const built = await buildAndUnpack();
        const packedManifest = JSON.parse(readFileSync(joinPath(built.unpackedPath, "package.json"), "utf-8")) as unknown;
        const committedManifest = JSON.parse(readFileSync(joinPath(CREATE_VOLTIS_ROOT, "package.json"), "utf-8")) as unknown;

        expect(packedManifest).toEqual(committedManifest);
        expect(existsSync(joinPath(built.unpackedPath, "dist"))).toBe(false);
    });

    test("is the only built file in its folder, beside its record: the build removes a file an earlier build left there", async () =>
    {
        const destinationPath = joinPath(await TemporaryFolders.create("voltis-release-create-voltis-"), "built");

        await mkdir(destinationPath, { recursive: true });
        await writeFile(joinPath(destinationPath, "create-voltis-0.0.1-older.tgz"), "an earlier build", "utf-8");

        const buildResult = await builderWritingInto(destinationPath).build();

        expect(buildResult.outcome).toBe("built");
        expect(readdirSync(destinationPath).sort()).toEqual([PackageBuildRecord.FILE_NAME, `create-voltis-${COMMITTED_VERSION}.tgz`]);
    });

    slowTest("installed into an empty folder, runs as create-voltis and makes an app that declares the framework's minor", async () =>
    {
        const built = await buildAndUnpack();
        const installRoot = await TemporaryFolders.create("voltis-release-create-voltis-install-");

        await writeFile(joinPath(installRoot, "package.json"), JSON.stringify({ name: "empty-folder", private: true }), "utf-8");

        // The file has no dependencies, so the install reads nothing from the registry.
        const install = Bun.spawnSync([process.execPath, "add", built.archiveFilePath], { cwd: installRoot, stdout: "pipe", stderr: "pipe" });

        expect(install.exitCode).toBe(0);

        const command = await SubprocessApp.start(installRoot, {
            executable: "node_modules/.bin/create-voltis",
            arguments: ["my-app", "--no-install"],
            readiness: { kind: "spawned" },
        });
        const run = await command.waitForFinishedRun();
        const applicationManifest = JSON.parse(readFileSync(joinPath(installRoot, "my-app", "package.json"), "utf-8")) as {
            readonly dependencies: Readonly<Record<string, string>>;
        };

        expect(run.exit).toEqual({ exitCode: 0, signalCode: null });
        expect(applicationManifest.dependencies["voltis"]).toBe(`~${COMMITTED_VERSION.split(".").slice(0, 2).join(".")}.0`);
        expect(existsSync(joinPath(installRoot, "my-app", ".gitignore"))).toBe(true);
        expect(existsSync(joinPath(installRoot, "my-app", "storage", "logs", ".gitkeep"))).toBe(true);
    }, INSTALL_CASE_TIMEOUT_MS);
});
