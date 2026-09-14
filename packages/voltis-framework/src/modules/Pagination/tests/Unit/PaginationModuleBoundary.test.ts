import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The Pagination module's boundary, pinned over the real source tree.
 *
 * The dependency direction is Database → Pagination → Http: Database
 * consumes the page classes, the cursor vocabulary and the request
 * reader, and Pagination consumes Http's request, URL and validation
 * surfaces — never the reverse in either link. A cycle in either
 * direction would be a runtime hazard as much as a design one (two
 * bundle copies of a class, an import that resolves to `undefined`
 * at module evaluation), and nothing but this scan would notice it
 * until it bit.
 *
 * Tests are skipped: they exercise a module, including against the
 * neighbours the module itself may not import.
 */

const MODULES_ROOT = new URL("../../../", import.meta.url).pathname;
const PAGINATION_ROOT = join(MODULES_ROOT, "Pagination");
const HTTP_ROOT = join(MODULES_ROOT, "Http");

const DATABASE_IMPORT_PREFIX = "@voltis/modules/Database/";
const PAGINATION_IMPORT_PREFIX = "@voltis/modules/Pagination/";

function collectSourceFiles(directory: string): string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory))
    {
        const fullPath = join(directory, entry);
        const stats = statSync(fullPath);

        if (stats.isDirectory())
        {
            if (entry === "tests")
            {
                continue;
            }

            files.push(...collectSourceFiles(fullPath));
            continue;
        }

        if (stats.isFile() && entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

function filesImporting(moduleRoot: string, forbiddenPrefix: string): string[]
{
    return collectSourceFiles(moduleRoot)
        .filter((filePath) => readFileSync(filePath, "utf8").includes(forbiddenPrefix))
        .map((filePath) => relative(moduleRoot, filePath));
}

describe("the Pagination module boundary", () => {
    test("nothing under Pagination/ imports from the Database module — the walk consumes the pages, never the reverse", () => {
        // Sanity check the scanner: the reader is a real source file
        // that must be in the scan, so an empty result cannot be an
        // empty walk.
        expect(collectSourceFiles(PAGINATION_ROOT).some((filePath) => filePath.endsWith("PaginationRequestReader.ts"))).toBe(true);

        // If this fails, the fix is to move the dependency the other
        // way (Database imports Pagination) or to lift the shared
        // concept into Pagination — never to add an exclusion here.
        expect(filesImporting(PAGINATION_ROOT, DATABASE_IMPORT_PREFIX)).toEqual([]);
    });

    test("nothing under Http/ imports from the Pagination module — Http knows no pagination concept", () => {
        expect(collectSourceFiles(HTTP_ROOT).some((filePath) => filePath.endsWith("HttpRequest.ts"))).toBe(true);

        expect(filesImporting(HTTP_ROOT, PAGINATION_IMPORT_PREFIX)).toEqual([]);
    });
});
