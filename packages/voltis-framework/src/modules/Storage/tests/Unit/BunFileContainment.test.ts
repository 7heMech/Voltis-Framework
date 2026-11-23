import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * A file a browser asks for is read only through `Storage/LocalFile`,
 * the framework's one wrapper around `Bun.file()` on the request path:
 * nothing in the modules that answer a request may open a file by
 * another route, where a request's path could reach it without the
 * public file index's checks.
 *
 * The scan covers the modules that serve requests: `Http`, `Server`,
 * `Storage` and `View`. Console commands, the container's caches and
 * the database driver read files of their own, never one a request
 * names, and stay outside it.
 */

const MODULES_ROOT = new URL("../../../", import.meta.url).pathname;
const SERVING_MODULES = ["Http", "Server", "Storage", "View"] as const;
const LOCAL_FILE_RELATIVE_PATH = join("Storage", "LocalFile.ts");

function sourceFilesIn(directory: string): string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory))
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            // Tests read their own fixtures; the rule governs the code
            // that ships.
            if (entry !== "tests")
            {
                files.push(...sourceFilesIn(fullPath));
            }

            continue;
        }

        if (entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

describe("Bun.file() in the modules that serve requests", () =>
{
    test("is called in Storage/LocalFile.ts and in no other file", () =>
    {
        const callers = SERVING_MODULES
            .flatMap((moduleName) => sourceFilesIn(join(MODULES_ROOT, moduleName)))
            .filter((filePath) => readFileSync(filePath, "utf-8").includes("Bun.file("))
            .map((filePath) => relative(MODULES_ROOT, filePath));

        expect(callers).toEqual([LOCAL_FILE_RELATIVE_PATH]);
    });

    test("the scan reaches every serving module, so a renamed folder cannot empty it", () =>
    {
        for (const moduleName of SERVING_MODULES)
        {
            expect(sourceFilesIn(join(MODULES_ROOT, moduleName)).length).toBeGreaterThan(0);
        }
    });
});
