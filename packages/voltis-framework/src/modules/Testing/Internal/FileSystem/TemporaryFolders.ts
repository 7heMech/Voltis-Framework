import { afterEach } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

/**
 * Temporary folders a suite makes and this class removes. Each is made in
 * the OS's temp folder under a prefix that names the suite
 * (`voltis-<scope>-`), so a folder left by a crashed run can be traced to
 * the suite that made it, and is handed back as its real path, so it
 * compares equal to a path a child process reports, which on macOS goes
 * through `/private`.
 *
 * A suite calls `installTeardown()` once, which removes every folder made
 * after each case, with whatever was written into it.
 */
export class TemporaryFolders
{
    public static readonly displayName: string = "TemporaryFolders";

    private static readonly PREFIX_START: string = "voltis-";

    private static readonly madeFolders: Set<string> = new Set<string>();

    /** Makes an empty folder whose name starts with `prefix`, which must start with `voltis-`. */
    public static async create(prefix: string): Promise<string>
    {
        if (prefix.startsWith(TemporaryFolders.PREFIX_START) === false)
        {
            throw new Error(`A temporary folder's prefix starts with '${TemporaryFolders.PREFIX_START}', so a leftover can be traced, and '${prefix}' does not.`);
        }

        const folderPath = await realpath(await mkdtemp(joinPath(tmpdir(), prefix)));

        TemporaryFolders.madeFolders.add(folderPath);

        return folderPath;
    }

    /** Removes every folder made since the last removal. */
    public static async removeAll(): Promise<void>
    {
        const foldersToRemove = [...TemporaryFolders.madeFolders];

        TemporaryFolders.madeFolders.clear();

        await Promise.all(foldersToRemove.map((folderPath) => rm(folderPath, { recursive: true, force: true })));
    }

    /** Removes every folder made after each case of the suite that calls it. */
    public static installTeardown(): void
    {
        afterEach(async () =>
        {
            await TemporaryFolders.removeAll();
        });
    }
}
