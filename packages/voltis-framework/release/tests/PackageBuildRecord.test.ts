import { describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";
import { ScratchGitRepository } from "#voltis/modules/Testing/Internal/Git/ScratchGitRepository";
import { PackageBuildRecord } from "../PackageBuildRecord";
import type { PackageBuildRecordContents } from "../Types/PackageBuildRecordContents";

/**
 * The record a build writes beside a built package file, and how
 * `release:status` judges the file waiting in a `dist/` folder by it. A
 * file built from an older commit stays in `dist/` until something
 * removes it, and `bun publish <file>` checks nothing, so this file pins
 * that the record names the commit checked out and counts only the
 * uncommitted changes that reach the package, and that a missing,
 * malformed or mismatched record makes the file one to build again,
 * never one reported as current.
 */

const gitTest = test.skipIf(Bun.which("git") === null);

const PACKAGE_FOLDER = "packages/framework";

const ARCHIVE_FILE_NAME = "voltis-0.1.0.tgz";

const COMMIT = "4e25373f0a9b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";

const OTHER_COMMIT = "fe4831b60a9b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";

/** A record as a build writes one, with any field replaced. */
function recordWith(changes: Readonly<Record<string, unknown>> = {}): Record<string, unknown>
{
    return {
        archiveFileName: ARCHIVE_FILE_NAME,
        commit: COMMIT,
        hadUncommittedChanges: false,
        builtAt: "2026-12-16T09:30:00.000Z",
        ...changes,
    };
}

/** A `dist/` folder holding each named file, as an empty stand-in for a built package, and the record's text when one is given. */
async function createDistFolder(archiveFileNames: readonly string[], recordText: string | null): Promise<string>
{
    const distFolderPath = await TemporaryFolders.create("voltis-release-build-record-");

    for (const archiveFileName of archiveFileNames)
    {
        await writeFile(joinPath(distFolderPath, archiveFileName), "", "utf-8");
    }

    if (recordText !== null)
    {
        await writeFile(joinPath(distFolderPath, PackageBuildRecord.FILE_NAME), recordText, "utf-8");
    }

    return distFolderPath;
}

/** A repository holding one package and the licence at its root, both committed, with the package's `dist/` folder made and left untracked. */
async function createRepositoryWithPackage(): Promise<ScratchGitRepository>
{
    const repository = await ScratchGitRepository.create("voltis-release-build-record-repository-");

    await repository.commit("Add the package.", {
        "LICENSE": "Apache-2.0",
        [`${PACKAGE_FOLDER}/package.json`]: JSON.stringify({ name: "voltis", version: "0.1.0" }),
        [`${PACKAGE_FOLDER}/src/main.ts`]: "export {};",
        "packages/starter/package.json": JSON.stringify({ name: "create-voltis", version: "0.1.0" }),
    });
    await mkdir(joinPath(repository.path, PACKAGE_FOLDER, "dist"));

    return repository;
}

/** Writes the record of a built file in the repository's package, as a build does, and reads it back. */
async function writeRecordIn(repository: ScratchGitRepository): Promise<PackageBuildRecordContents>
{
    const packageRootPath = joinPath(repository.path, PACKAGE_FOLDER);
    const archiveFilePath = joinPath(packageRootPath, "dist", ARCHIVE_FILE_NAME);

    await writeFile(archiveFilePath, "", "utf-8");
    await PackageBuildRecord.writeFor(archiveFilePath, packageRootPath, joinPath(repository.path, "LICENSE"));

    return JSON.parse(await readFile(joinPath(packageRootPath, "dist", PackageBuildRecord.FILE_NAME), "utf-8")) as PackageBuildRecordContents;
}

function headCommitOf(repository: ScratchGitRepository): string
{
    return repository.run(["rev-parse", "HEAD"]).trim();
}

describe("PackageBuildRecord", () =>
{
    TemporaryFolders.installTeardown();

    describe("the record a build writes", () =>
    {
        gitTest("names the built file, the full hash of the commit checked out and when it was built", async () =>
        {
            const repository = await createRepositoryWithPackage();
            const record = await writeRecordIn(repository);

            expect(record.archiveFileName).toBe(ARCHIVE_FILE_NAME);
            expect(record.commit).toBe(headCommitOf(repository));
            expect(record.hadUncommittedChanges).toBe(false);
            expect(Number.isNaN(Date.parse(record.builtAt))).toBe(false);
        });

        gitTest("counts a change to a tracked file of the package as uncommitted", async () =>
        {
            const repository = await createRepositoryWithPackage();

            await repository.writeFiles({ [`${PACKAGE_FOLDER}/src/main.ts`]: "export const changed = true;" });

            expect((await writeRecordIn(repository)).hadUncommittedChanges).toBe(true);
        });

        gitTest("counts a change to the repository's licence, which the build copies into the package, as uncommitted", async () =>
        {
            const repository = await createRepositoryWithPackage();

            await repository.writeFiles({ "LICENSE": "Apache-2.0, changed" });

            expect((await writeRecordIn(repository)).hadUncommittedChanges).toBe(true);
        });

        gitTest("counts a staged change as uncommitted, since a commit does not hold it yet", async () =>
        {
            const repository = await createRepositoryWithPackage();

            await repository.writeFiles({ [`${PACKAGE_FOLDER}/package.json`]: JSON.stringify({ name: "voltis", version: "0.1.1" }) });
            repository.run(["add", "--all"]);

            expect((await writeRecordIn(repository)).hadUncommittedChanges).toBe(true);
        });

        gitTest("does not count a change to another package, which this package does not ship", async () =>
        {
            const repository = await createRepositoryWithPackage();

            await repository.writeFiles({ "packages/starter/package.json": JSON.stringify({ name: "create-voltis", version: "0.1.1" }) });

            expect((await writeRecordIn(repository)).hadUncommittedChanges).toBe(false);
        });

        gitTest("does not count an untracked file, which the build refuses to pack on its own, or the dist/ folder's own files", async () =>
        {
            const repository = await createRepositoryWithPackage();

            await repository.writeFiles({ [`${PACKAGE_FOLDER}/src/stray.ts`]: "export {};" });

            expect((await writeRecordIn(repository)).hadUncommittedChanges).toBe(false);
        });

        gitTest("is judged current against the commit it was built from, and built from another commit after a new commit", async () =>
        {
            const repository = await createRepositoryWithPackage();
            const distFolderPath = joinPath(repository.path, PACKAGE_FOLDER, "dist");

            await writeRecordIn(repository);

            const builtFromCommit = headCommitOf(repository);

            await repository.commit("Change the package.", { [`${PACKAGE_FOLDER}/src/main.ts`]: "export const later = true;" });

            expect(PackageBuildRecord.judge(distFolderPath, builtFromCommit).state).toBe("current");
            expect(PackageBuildRecord.judge(distFolderPath, headCommitOf(repository)).state).toBe("built-from-another-commit");
        });
    });

    describe("judging the built file waiting in a dist/ folder", () =>
    {
        test("finds none when the folder is not there, as after bun run clean:package", async () =>
        {
            const parentPath = await TemporaryFolders.create("voltis-release-build-record-");

            expect(PackageBuildRecord.judge(joinPath(parentPath, "dist"), COMMIT)).toEqual({ state: "none" });
        });

        test("finds none in a folder holding a record but no built file", async () =>
        {
            const distFolderPath = await createDistFolder([], JSON.stringify(recordWith()));

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT)).toEqual({ state: "none" });
        });

        test("finds the file current when the record names it, the commit being released and no uncommitted changes", async () =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], JSON.stringify(recordWith()));

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT)).toEqual({ state: "current", record: recordWith() as PackageBuildRecordContents });
        });

        test("finds the file built from another commit when the record names a commit other than the one being released", async () =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], JSON.stringify(recordWith()));

            expect(PackageBuildRecord.judge(distFolderPath, OTHER_COMMIT).state).toBe("built-from-another-commit");
        });

        test("names another commit ahead of uncommitted changes, since building again from the released commit is the fix for both", async () =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], JSON.stringify(recordWith({ hadUncommittedChanges: true })));

            expect(PackageBuildRecord.judge(distFolderPath, OTHER_COMMIT).state).toBe("built-from-another-commit");
        });

        test("finds the file built with uncommitted changes when the commit matches but the record says the package had changes", async () =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], JSON.stringify(recordWith({ hadUncommittedChanges: true })));

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT).state).toBe("built-with-uncommitted-changes");
        });

        test("accepts a commit named by a repository that uses SHA-256 hashes", async () =>
        {
            const sha256Commit = "a".repeat(64);
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], JSON.stringify(recordWith({ commit: sha256Commit })));

            expect(PackageBuildRecord.judge(distFolderPath, sha256Commit).state).toBe("current");
        });

        test("hands back only the record's own fields, leaving out any other key the file holds", async () =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], JSON.stringify(recordWith({ note: "added by hand" })));
            const judged = PackageBuildRecord.judge(distFolderPath, COMMIT);

            if (judged.state !== "current")
            {
                throw new Error(`Expected the file to be judged current, and it was judged ${judged.state}.`);
            }

            expect(Object.keys(judged.record).sort()).toEqual(["archiveFileName", "builtAt", "commit", "hadUncommittedChanges"]);
        });
    });

    describe("a built file with no usable record must be built again", () =>
    {
        test("when the folder holds no record, as for a file built before builds wrote one", async () =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], null);

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT)).toEqual({ state: "unrecorded", archiveFileNames: [ARCHIVE_FILE_NAME] });
        });

        test("when the record names a file other than the one in the folder", async () =>
        {
            const distFolderPath = await createDistFolder(["voltis-0.1.1.tgz"], JSON.stringify(recordWith()));

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT)).toEqual({ state: "unrecorded", archiveFileNames: ["voltis-0.1.1.tgz"] });
        });

        test("when the folder holds a second built file beside the one the record names, which no build put there", async () =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME, "voltis-0.2.0.tgz"], JSON.stringify(recordWith()));

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT)).toEqual({
                state: "unrecorded",
                archiveFileNames: [ARCHIVE_FILE_NAME, "voltis-0.2.0.tgz"],
            });
        });

        test.each([
            ["is not JSON", "{ not json"],
            ["is empty", ""],
            ["is JSON null", "null"],
            ["is a JSON array", JSON.stringify([recordWith()])],
            ["holds its fields only under a __proto__ key", JSON.stringify({ ["__proto__"]: recordWith() })],
        ])("when the record %s", async (_description, recordText) =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], recordText);

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT).state).toBe("unrecorded");
        });

        test.each([
            ["a commit in git's short form", { commit: COMMIT.slice(0, 8) }],
            ["a commit with a character that is not hexadecimal", { commit: `${COMMIT.slice(0, 39)}g` }],
            ["a commit in capitals, which git never prints", { commit: COMMIT.toUpperCase() }],
            ["a commit that is a number", { commit: 4 }],
            ["no commit", { commit: undefined }],
            ["uncommitted changes written as a string", { hadUncommittedChanges: "false" }],
            ["a build time that is not an ISO 8601 time in UTC", { builtAt: "16 December 2026" }],
            ["a build time on a day no month has", { builtAt: "2026-02-31T09:30:00.000Z" }],
            ["a file name that leads out of the folder to a file of the same name", { archiveFileName: `../dist/${ARCHIVE_FILE_NAME}` }],
            ["a file name that is a number", { archiveFileName: 1 }],
        ])("when the record holds %s", async (_description, changes) =>
        {
            const distFolderPath = await createDistFolder([ARCHIVE_FILE_NAME], JSON.stringify(recordWith(changes)));

            expect(PackageBuildRecord.judge(distFolderPath, COMMIT).state).toBe("unrecorded");
        });
    });
});
