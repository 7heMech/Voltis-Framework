import { existsSync, readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename as baseNameOf, dirname as dirnamePath, join as joinPath, relative as relativePath } from "node:path";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";
import { GitCommand } from "./GitCommand";
import type { BuiltPackageState } from "./Types/BuiltPackageState";
import type { PackageBuildRecordContents } from "./Types/PackageBuildRecordContents";

/**
 * The record of what a built package file was made from, written beside
 * it as `build-record.json` when `PackageBuilder` builds it, and read back
 * by `bun run release:status` to say whether the file waiting in a
 * `dist/` folder is one a release can publish.
 *
 * A built file outlives the commit it was built from: one built days ago
 * still sits in `dist/`, and `bun publish <file>` runs no script that
 * could notice. The record names the commit the file was built from and
 * whether the package's tracked files, or the repository's licence, had
 * changes no commit holds, so a stale file is caught before it is
 * published rather than after.
 *
 * The record is a file on disk, which anything can change, so it is read
 * as untrusted: each field is held to its own shape, and a record that is
 * missing, unreadable, or names a file that is not there leaves the built
 * file `unrecorded`, which must be built again.
 */
export class PackageBuildRecord
{
    public static readonly displayName: string = "PackageBuildRecord";

    /** The record's name in the folder that holds the built file. */
    public static readonly FILE_NAME: string = "build-record.json";

    /** A full commit hash: forty hexadecimal digits, or sixty-four in a repository that uses SHA-256. */
    private static readonly COMMIT_PATTERN: RegExp = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

    /**
     * Writes the record of the file at `archiveFilePath`, built from the
     * package at `packageRootPath`, whose licence is copied in from
     * `licenceFilePath`. It reads the commit checked out and whether
     * those files have uncommitted changes. An untracked file is never
     * counted: the build refuses one in the files that ship.
     */
    public static async writeFor(archiveFilePath: string, packageRootPath: string, licenceFilePath: string): Promise<void>
    {
        const commit = (await GitCommand.run(["rev-parse", "HEAD"], packageRootPath)).trim();
        const changedFiles = await GitCommand.run(
            ["status", "--porcelain", "--untracked-files=no", "--", ".", relativePath(packageRootPath, licenceFilePath)],
            packageRootPath
        );
        const contents: PackageBuildRecordContents = {
            archiveFileName: baseNameOf(archiveFilePath),
            commit: commit,
            hadUncommittedChanges: changedFiles.trim().length > 0,
            builtAt: new SystemClock().now().toIso({ precision: IsoPrecision.Milliseconds }),
        };

        await writeFile(
            joinPath(dirnamePath(archiveFilePath), PackageBuildRecord.FILE_NAME),
            `${JSON.stringify(contents, null, 2)}\n`,
            "utf-8"
        );
    }

    /**
     * Judges the built file waiting in `destinationDirectoryPath`, a
     * package's `dist/` folder, against `releasedCommit`, the full hash
     * of the commit being released.
     */
    public static judge(destinationDirectoryPath: string, releasedCommit: string): BuiltPackageState
    {
        const archiveFileNames = PackageBuildRecord.archiveFileNamesIn(destinationDirectoryPath);

        if (archiveFileNames.length === 0)
        {
            return { state: "none" };
        }

        const record = PackageBuildRecord.readFrom(destinationDirectoryPath);

        // One built file, the one the record names: the builder empties the
        // folder before it writes, so any other file was put there by hand.
        if (record === null || archiveFileNames.length !== 1 || archiveFileNames[0] !== record.archiveFileName)
        {
            return { state: "unrecorded", archiveFileNames: archiveFileNames };
        }

        if (record.commit !== releasedCommit)
        {
            return { state: "built-from-another-commit", record: record };
        }

        if (record.hadUncommittedChanges)
        {
            return { state: "built-with-uncommitted-changes", record: record };
        }

        return { state: "current", record: record };
    }

    /**
     * Whether `builtAt` is a time as `writeFor()` writes one: an ISO 8601
     * instant on a real calendar date, in UTC to the millisecond, written
     * back exactly as it was read.
     */
    private static isBuildTime(builtAt: string): boolean
    {
        const parsedTime = Instant.tryFromIso(builtAt);

        return parsedTime.ok && parsedTime.value.toIso({ precision: IsoPrecision.Milliseconds }) === builtAt;
    }

    /** The built package files in the folder, by name, or none when the folder is not there. */
    private static archiveFileNamesIn(destinationDirectoryPath: string): readonly string[]
    {
        if (existsSync(destinationDirectoryPath) === false)
        {
            return [];
        }

        return readdirSync(destinationDirectoryPath, { withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith(".tgz"))
            .map((entry) => entry.name)
            .sort();
    }

    /**
     * The record in the folder, each field held to its own shape and the
     * result built from those fields alone, or `null` when it is missing,
     * is not JSON, or holds a field of another shape.
     */
    private static readFrom(destinationDirectoryPath: string): PackageBuildRecordContents | null
    {
        const recordPath = joinPath(destinationDirectoryPath, PackageBuildRecord.FILE_NAME);

        if (existsSync(recordPath) === false)
        {
            return null;
        }

        let parsed: unknown;

        try
        {
            parsed = JSON.parse(readFileSync(recordPath, "utf-8"));
        }
        catch
        {
            // Unreadable is the outcome this method names with `null`: the
            // built file is then reported as one to build again.
            return null;
        }

        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        {
            return null;
        }

        const fields = parsed as Record<string, unknown>;
        const archiveFileName = fields["archiveFileName"];
        const commit = fields["commit"];
        const hadUncommittedChanges = fields["hadUncommittedChanges"];
        const builtAt = fields["builtAt"];

        // The name is bounded by `judge()`, which accepts it only when it is
        // the one built file the folder holds.
        if (typeof archiveFileName !== "string")
        {
            return null;
        }

        if (typeof commit !== "string" || PackageBuildRecord.COMMIT_PATTERN.test(commit) === false)
        {
            return null;
        }

        if (typeof hadUncommittedChanges !== "boolean")
        {
            return null;
        }

        if (typeof builtAt !== "string" || PackageBuildRecord.isBuildTime(builtAt) === false)
        {
            return null;
        }

        return {
            archiveFileName: archiveFileName,
            commit: commit,
            hadUncommittedChanges: hadUncommittedChanges,
            builtAt: builtAt,
        };
    }
}
