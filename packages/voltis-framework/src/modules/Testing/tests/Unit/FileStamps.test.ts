import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { FileStamps } from "#voltis/modules/Testing/Internal/FileSystem/FileStamps";

/**
 * `FileStamps` is what the rotation suites tell files apart and age them
 * with, so a wrong identity or time would make those suites assert on the
 * wrong file or the wrong day.
 */

let temporaryDirectory: string;

beforeEach(() =>
{
    temporaryDirectory = mkdtempSync(joinPath(tmpdir(), "voltis-file-stamps-"));
});

afterEach(() =>
{
    rmSync(temporaryDirectory, { recursive: true, force: true });
});

function writeFileAt(name: string): string
{
    const path = joinPath(temporaryDirectory, name);

    writeFileSync(path, "line\n", "utf-8");

    return path;
}

describe("FileStamps.identityOf", () =>
{
    test("a file keeps its identity through a rename, which is how an archive is told from the live file", () =>
    {
        const livePath = writeFileAt("app.log");
        const identityBefore = FileStamps.identityOf(livePath);
        const archivePath = joinPath(temporaryDirectory, "app-2026-11-11.log");

        renameSync(livePath, archivePath);

        expect(FileStamps.identityOf(archivePath)).toBe(identityBefore);
    });

    test("two files have different identities, so a new live file at the same path is told apart", () =>
    {
        const firstPath = writeFileAt("app.log");
        const firstIdentity = FileStamps.identityOf(firstPath);

        renameSync(firstPath, joinPath(temporaryDirectory, "archived.log"));
        writeFileAt("app.log");

        expect(FileStamps.identityOf(firstPath)).not.toBe(firstIdentity);
    });

    test("the identity is the device and inode, as the platform reports them", () =>
    {
        const path = writeFileAt("app.log");
        const stats = statSync(path, { bigint: true });

        expect(FileStamps.identityOf(path)).toBe(`${stats.dev}:${stats.ino}`);
    });

    test("a symbolic link answers its own identity, not its target's", () =>
    {
        const targetPath = writeFileAt("app.log");
        const linkPath = joinPath(temporaryDirectory, "current.log");

        symlinkSync(targetPath, linkPath);

        expect(FileStamps.identityOf(linkPath)).not.toBe(FileStamps.identityOf(targetPath));
    });

    test("a missing path throws, rather than answering an identity nothing has", () =>
    {
        expect(() => FileStamps.identityOf(joinPath(temporaryDirectory, "missing.log"))).toThrow(/ENOENT/u);
    });
});

describe("FileStamps.setModifiedAt", () =>
{
    test("sets the modification time to the instant, to the millisecond", () =>
    {
        const path = writeFileAt("app.log");
        const yesterdayEvening = Instant.fromIso("2026-11-10T23:59:58.250Z");

        FileStamps.setModifiedAt(path, yesterdayEvening);

        expect(statSync(path).mtimeMs).toBe(yesterdayEvening.toEpochMilliseconds());
    });

    test("a time in the future is set as given, for the cases that pin a clock behind the disk", () =>
    {
        const path = writeFileAt("app.log");
        const future = Instant.fromIso("2030-01-01T00:00:00.000Z");

        FileStamps.setModifiedAt(path, future);

        expect(statSync(path).mtimeMs).toBe(future.toEpochMilliseconds());
    });
});
