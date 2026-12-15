import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname as dirnamePath, join as joinPath } from "node:path";

import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";

/**
 * The shared temporary folders. A suite relies on each folder being new
 * and empty, on its path being the real one, so it compares equal to a
 * path a child process prints, and on every folder being gone after the
 * case, contents included, so no run leaves anything behind.
 */

TemporaryFolders.installTeardown();

describe("TemporaryFolders", () =>
{
    test("makes a new, empty folder in the OS's temp folder, named with the prefix, as its real path", async () =>
    {
        const folderPath = await TemporaryFolders.create("voltis-temporary-folders-");

        expect(existsSync(folderPath)).toBe(true);
        expect(readdirSync(folderPath)).toEqual([]);
        expect(basename(folderPath).startsWith("voltis-temporary-folders-")).toBe(true);
        expect(dirnamePath(folderPath)).toBe(realpathSync(tmpdir()));
        expect(realpathSync(folderPath)).toBe(folderPath);
    });

    test("makes a different folder each time", async () =>
    {
        const firstFolder = await TemporaryFolders.create("voltis-temporary-folders-");
        const secondFolder = await TemporaryFolders.create("voltis-temporary-folders-");

        expect(firstFolder).not.toBe(secondFolder);
    });

    test("refuses a prefix that does not start with voltis-, naming it", async () =>
    {
        await expect(TemporaryFolders.create("scratch-")).rejects.toThrow("'scratch-' does not");
    });

    test("removeAll() removes every folder made, with what was written into it, and a second call finds nothing to remove", async () =>
    {
        const firstFolder = await TemporaryFolders.create("voltis-temporary-folders-");
        const secondFolder = await TemporaryFolders.create("voltis-temporary-folders-");

        writeFileSync(joinPath(firstFolder, "written.txt"), "contents", "utf-8");

        await TemporaryFolders.removeAll();

        expect(existsSync(firstFolder)).toBe(false);
        expect(existsSync(secondFolder)).toBe(false);
        await expect(TemporaryFolders.removeAll()).resolves.toBeUndefined();
    });
});
