import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * The declaration DSL, the expression helpers and the ORM's relation
 * and part helpers are the module's whole helper vocabulary, and each
 * one is a file whose name IS the exported function's name. That makes
 * the barrel's coverage mechanically checkable, in both directions:
 *
 *   - a helper file with no export line is a function userland cannot
 *     reach, and the miss is invisible — nothing fails, the helper is
 *     simply absent from `voltis/database`;
 *   - an export line naming a file that no longer exists is a broken
 *     barrel, which at least fails loudly, but is worth catching in
 *     the same sweep.
 *
 * This is deliberately NOT the export-surface pin: that file owns the
 * exact value list and the internals deny-list. This one owns the
 * narrower claim that every helper DIRECTORY is fully published.
 */

const MODULE_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const HELPER_DIRECTORIES: readonly string[] = ["Schema/Helpers", "Query/Helpers", "Orm/Helpers"];

/** Floors, so a directory that failed to read cannot pass this file over an empty set. */
const MINIMUM_HELPER_COUNTS: Readonly<Record<string, number>> = {
    "Schema/Helpers": 30,
    "Query/Helpers": 40,
    "Orm/Helpers": 9,
};

function helperNamesIn(relativeDirectory: string): readonly string[]
{
    return readdirSync(join(MODULE_ROOT, relativeDirectory))
        .filter((entry) => entry.endsWith(".ts"))
        .map((entry) => entry.replace(/\.ts$/, ""))
        .sort();
}

/** Every `export { name } from ".../<directory>/name"` line the barrel carries for one helper directory. */
function exportedHelperNamesFrom(relativeDirectory: string): readonly string[]
{
    const barrel = readFileSync(join(MODULE_ROOT, "main.ts"), "utf-8");
    const exportPattern = new RegExp(
        `export \\{\\s*([A-Za-z0-9_]+)[^}]*\\}\\s*from\\s*"@voltis/modules/Database/${relativeDirectory}/([A-Za-z0-9_]+)"`,
        "g"
    );

    return [...barrel.matchAll(exportPattern)].map((match) => match[2] as string).sort();
}

describe("every helper file is published from the module barrel", () => {
    test("the scan reads the real directories and the real barrel", () => {
        // Without this, a wrong root would leave both sides empty and
        // every comparison below would pass over nothing.
        for (const relativeDirectory of HELPER_DIRECTORIES)
        {
            expect(helperNamesIn(relativeDirectory).length)
                .toBeGreaterThanOrEqual(MINIMUM_HELPER_COUNTS[relativeDirectory] as number);
            expect(exportedHelperNamesFrom(relativeDirectory).length)
                .toBeGreaterThanOrEqual(MINIMUM_HELPER_COUNTS[relativeDirectory] as number);
        }
    });

    test.each([...HELPER_DIRECTORIES])("%s: the files and the export lines are the same set, both ways", (relativeDirectory: string) => {
        const helperFiles = helperNamesIn(relativeDirectory);
        const exportedNames = exportedHelperNamesFrom(relativeDirectory);

        expect(helperFiles.filter((helperName) => exportedNames.includes(helperName) === false)).toEqual([]);
        expect(exportedNames.filter((exportedName) => helperFiles.includes(exportedName) === false)).toEqual([]);
    });

    test.each([...HELPER_DIRECTORIES])("%s: the barrel names each helper exactly once", (relativeDirectory: string) => {
        const exportedNames = exportedHelperNamesFrom(relativeDirectory);

        expect(exportedNames).toEqual([...new Set(exportedNames)]);
    });

    test("the exported NAME matches the file name — a helper is reached by the name its file carries", () => {
        const barrel = readFileSync(join(MODULE_ROOT, "main.ts"), "utf-8");
        const missingLines: string[] = [];

        for (const relativeDirectory of HELPER_DIRECTORIES)
        {
            for (const helperName of helperNamesIn(relativeDirectory))
            {
                const expectedLine = `export { ${helperName} } from "@voltis/modules/Database/${relativeDirectory}/${helperName}"`;

                if (barrel.includes(expectedLine) === false)
                {
                    missingLines.push(expectedLine);
                }
            }
        }

        // The LIST is the assertion, so a failure names the missing
        // lines rather than printing the whole barrel back.
        expect(missingLines).toEqual([]);
    });
});
