import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { TrackedFileListError } from "../Errors/TrackedFileListError";
import { PackageBuilder } from "../PackageBuilder";
import { UntrackedFileFinder } from "../UntrackedFileFinder";

/**
 * The check a release build makes first: every file a pack of the
 * package took must be tracked by git. A pack takes any file in a folder
 * the package's `files` list names, so a stray `.env` or a forgotten
 * scratch file would otherwise be published. Each case builds a small
 * git repository in a temporary folder with a package inside it. The
 * finder's cases pin which files are named: by their path from the
 * package's folder, matched exactly whatever the name holds, an ignored
 * file counted as untracked, and a folder outside any checkout refused
 * outright. The builder's case pins that a real pack holding such a file
 * ends the build before it writes anything.
 */

type FileTree = Readonly<Record<string, string>>;

type SampleRepository = {
    /** The repository's root, where `git init` ran. */
    readonly repositoryPath: string;

    /** The package's folder inside the repository. */
    readonly packagePath: string;

    /** A folder of its own, holding what the pack took. */
    readonly unpackedPath: string;
};

const FRAMEWORK_NODE_MODULES = fileURLToPath(new URL("../../node_modules", import.meta.url));

/** Settings that keep the developer's own git configuration out of every case. */
const ISOLATED_GIT_SETTINGS: readonly string[] = [
    "-c", "core.excludesFile=/dev/null",
    "-c", "commit.gpgSign=false",
    "-c", "user.name=Voltis Tests",
    "-c", "user.email=tests@voltis.invalid",
];

let temporaryRoots: string[] = [];

afterEach(async () =>
{
    await Promise.all(temporaryRoots.map((temporaryRoot) => rm(temporaryRoot, { recursive: true, force: true })));
    temporaryRoots = [];
});

async function createTemporaryRoot(): Promise<string>
{
    const temporaryRoot = await realpath(await mkdtemp(joinPath(tmpdir(), "voltis-release-untracked-files-")));

    temporaryRoots.push(temporaryRoot);

    return temporaryRoot;
}

async function writeFileTree(rootPath: string, fileTree: FileTree): Promise<void>
{
    for (const [relativePath, contents] of Object.entries(fileTree))
    {
        const absolutePath = joinPath(rootPath, relativePath);

        await mkdir(dirnamePath(absolutePath), { recursive: true });
        await writeFile(absolutePath, contents, "utf-8");
    }
}

function runGit(repositoryPath: string, gitArguments: readonly string[]): void
{
    const gitRun = Bun.spawnSync(["git", ...ISOLATED_GIT_SETTINGS, ...gitArguments], {
        cwd: repositoryPath,
        stdout: "pipe",
        stderr: "pipe",
    });

    if (gitRun.exitCode !== 0)
    {
        throw new Error(`git ${gitArguments.join(" ")} failed:\n${gitRun.stderr.toString()}`);
    }
}

/**
 * A repository with a package at `packages/sample`. `trackedFiles` are
 * written into the package and added to git, `untrackedFiles` are
 * written into it and left out, and `packedFiles` names which of them
 * the unpacked pack holds.
 */
async function createSampleRepository(options: {
    readonly trackedFiles: FileTree;
    readonly untrackedFiles?: FileTree;
    readonly packedFiles: readonly string[];
}): Promise<SampleRepository>
{
    const temporaryRoot = await createTemporaryRoot();
    const repositoryPath = joinPath(temporaryRoot, "repository");
    const packagePath = joinPath(repositoryPath, "packages", "sample");
    const unpackedPath = joinPath(temporaryRoot, "unpacked");
    const allFiles: FileTree = { ...options.trackedFiles, ...options.untrackedFiles };

    await mkdir(packagePath, { recursive: true });
    runGit(repositoryPath, ["init", "--quiet"]);
    await writeFileTree(packagePath, options.trackedFiles);
    runGit(packagePath, ["add", "--", ...Object.keys(options.trackedFiles)]);
    await writeFileTree(packagePath, options.untrackedFiles ?? {});

    await mkdir(unpackedPath, { recursive: true });
    await writeFileTree(unpackedPath, Object.fromEntries(
        options.packedFiles.map((packedFile) => [packedFile, allFiles[packedFile] ?? ""])
    ));

    return { repositoryPath: repositoryPath, packagePath: packagePath, unpackedPath: unpackedPath };
}

describe("UntrackedFileFinder", () =>
{
    describe("what it names", () =>
    {
        test("names nothing when git tracks every file the pack took, a tracked file the pack left out among them", async () =>
        {
            const sample = await createSampleRepository({
                trackedFiles: {
                    "package.json": "{}",
                    "src/main.ts": "export {};",
                    "src/tests/main.test.ts": "export {};",
                },
                packedFiles: ["package.json", "src/main.ts"],
            });

            expect(await new UntrackedFileFinder(sample.packagePath).findIn(sample.unpackedPath)).toEqual([]);
        });

        test("names every packed file git does not track, by its path from the package's folder, sorted", async () =>
        {
            const sample = await createSampleRepository({
                trackedFiles: { "package.json": "{}", "src/main.ts": "export {};" },
                untrackedFiles: { "src/zz-scratch.ts": "export {};", "bin/stray.ts": "export {};", "src/.env": "SECRET=1" },
                packedFiles: ["package.json", "src/main.ts", "src/zz-scratch.ts", "bin/stray.ts", "src/.env"],
            });

            expect(await new UntrackedFileFinder(sample.packagePath).findIn(sample.unpackedPath)).toEqual([
                "bin/stray.ts",
                "src/.env",
                "src/zz-scratch.ts",
            ]);
        });

        test("names a file git ignores, since an ignored file is not tracked", async () =>
        {
            const sample = await createSampleRepository({
                trackedFiles: { ".gitignore": ".env\n", "src/main.ts": "export {};" },
                untrackedFiles: { ".env": "SECRET=1" },
                packedFiles: ["src/main.ts", ".env"],
            });

            expect(await new UntrackedFileFinder(sample.packagePath).findIn(sample.unpackedPath)).toEqual([".env"]);
        });

        test("counts a committed file and a file staged after the commit alike as tracked", async () =>
        {
            const sample = await createSampleRepository({
                trackedFiles: { "src/main.ts": "export {};" },
                packedFiles: ["src/main.ts", "src/staged.ts"],
            });

            runGit(sample.repositoryPath, ["commit", "--quiet", "-m", "The first commit."]);
            await writeFileTree(sample.packagePath, { "src/staged.ts": "export {};" });
            runGit(sample.packagePath, ["add", "--", "src/staged.ts"]);

            expect(await new UntrackedFileFinder(sample.packagePath).findIn(sample.unpackedPath)).toEqual([]);
        });
    });

    describe("how paths are matched", () =>
    {
        test("reads the tracked files of the package's folder: a file of the same name tracked at the repository's root does not count", async () =>
        {
            const sample = await createSampleRepository({
                trackedFiles: { "src/main.ts": "export {};" },
                untrackedFiles: { "README.md": "# Sample" },
                packedFiles: ["src/main.ts", "README.md"],
            });

            await writeFileTree(sample.repositoryPath, { "README.md": "# The repository" });
            runGit(sample.repositoryPath, ["add", "--", "README.md"]);

            expect(await new UntrackedFileFinder(sample.packagePath).findIn(sample.unpackedPath)).toEqual(["README.md"]);
        });

        test("matches a tracked name holding a line break or a quote mark exactly, which git would quote unless asked not to", async () =>
        {
            const nameWithLineBreak = "src/line\nbreak.ts";
            const nameWithQuoteMark = "src/quote\"mark.ts";
            const sample = await createSampleRepository({
                trackedFiles: { [nameWithLineBreak]: "export {};", [nameWithQuoteMark]: "export {};" },
                untrackedFiles: { "src/notes with a space.ts": "export {};" },
                packedFiles: [nameWithLineBreak, nameWithQuoteMark, "src/notes with a space.ts"],
            });

            // The names hold the characters themselves, not escapes of them.
            expect(nameWithLineBreak.charCodeAt(8)).toBe(10);
            expect(nameWithQuoteMark.charCodeAt(9)).toBe(34);
            expect(await new UntrackedFileFinder(sample.packagePath).findIn(sample.unpackedPath)).toEqual([
                "src/notes with a space.ts",
            ]);
        });
    });

    describe("a folder git cannot list", () =>
    {
        test("refuses a package folder outside any git checkout with TrackedFileListError, naming the folder", async () =>
        {
            const temporaryRoot = await createTemporaryRoot();
            const packagePath = joinPath(temporaryRoot, "not-a-repository");

            await writeFileTree(packagePath, { "src/main.ts": "export {};" });

            const finding = new UntrackedFileFinder(packagePath).findIn(packagePath);

            await expect(finding).rejects.toBeInstanceOf(TrackedFileListError);
            await expect(finding).rejects.toThrow(`The files git tracks in '${packagePath}' could not be listed.`);
        });
    });

    describe("in a package build", () =>
    {
        test("a pack that took a file git does not track ends the build, naming it, before anything is written", async () =>
        {
            // `.DS_Store` is left out by the pack itself, so it is never named.
            const sample = await createSampleRepository({
                trackedFiles: {
                    "package.json": JSON.stringify({ name: "sample-package", version: "0.0.0", files: ["src"] }),
                    "src/main.ts": "export {};",
                },
                untrackedFiles: { "src/stray.ts": "export {};", "src/.DS_Store": "" },
                packedFiles: [],
            });
            const destinationPath = joinPath(dirnamePath(sample.unpackedPath), "built");

            const buildResult = await new PackageBuilder({
                packageRootPath: sample.packagePath,
                declarations: { kind: "built-from-source", nodeModulesPath: FRAMEWORK_NODE_MODULES },
                licenceFilePath: joinPath(sample.repositoryPath, "LICENSE"),
                destinationDirectoryPath: destinationPath,
            }).build();

            expect(buildResult).toEqual({ outcome: "untracked-files-packed", untrackedFiles: ["src/stray.ts"] });
            expect(existsSync(destinationPath)).toBe(false);
        });
    });
});
