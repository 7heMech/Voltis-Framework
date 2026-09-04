import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * This test file pins the **architectural invariant** that `pg` AND
 * `pg-cursor` are imported by exactly ONE file in the framework:
 * `Database/Drivers/Postgres/Internal/PgClientAdapter.ts` — the same
 * containment the DateTime module applies to luxon. Every other file
 * speaks Voltis types (`DriverConnection`, `DriverCursor`,
 * `CompiledStatement`, `DriverQueryResult`) and the module's own
 * error taxonomy, so a pg upgrade, replacement, or an added MySQL
 * driver never ripples past the adapter seam. `PgCursorAdapter`
 * deliberately types the native cursor STRUCTURALLY rather than
 * importing it, so even the cursor wrapper stays inside this guard.
 *
 * The scan walks the ENTIRE modules tree, not just Database/ — the
 * invariant is framework-wide, and a stray `import from "pg"` in,
 * say, a Console command would be exactly the drift this guard
 * exists to make loud.
 */

const MODULES_ROOT = new URL("../../../", import.meta.url).pathname;
const ADAPTER_FILE_RELATIVE_PATH = join(
    "Database", "Drivers", "Postgres", "Internal", "PgClientAdapter.ts"
);

// Both quote styles: the codebase uses double quotes, but a
// single-quoted import would be the same leak. The pg-cursor entries
// are separate because `from "pg"` does not substring-match
// `from "pg-cursor"` (the closing quote sits after `pg`) — both
// specifiers are needed and neither shadows the other.
const BANNED_IMPORT_SPECIFIERS = [
    'from "pg"',
    "from 'pg'",
    'from "pg-cursor"',
    "from 'pg-cursor'",
] as const;

function collectTypeScriptFiles(directory: string): string[]
{
    const entries = readdirSync(directory);
    const files: string[] = [];

    for (const entry of entries)
    {
        const fullPath = join(directory, entry);
        const stats = statSync(fullPath);

        if (stats.isDirectory())
        {
            // Skip test directories — the live tier legitimately
            // proves pg-adjacent behaviour, and fixtures are not
            // framework source. The containment rule governs shipping
            // code.
            if (entry === "tests")
            {
                continue;
            }
            files.push(...collectTypeScriptFiles(fullPath));
            continue;
        }

        if (stats.isFile() && entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

function containsBannedImport(source: string): boolean
{
    return BANNED_IMPORT_SPECIFIERS.some((specifier) => source.includes(specifier));
}

describe("pg import containment", () =>
{
    test("only PgClientAdapter is permitted to import from pg or pg-cursor — anywhere in the framework source", () =>
    {
        const frameworkFiles = collectTypeScriptFiles(MODULES_ROOT);

        // Anti-vacuous, direction one: the adapter file must be seen
        // by the walk. If it moves without this path being updated,
        // the guard would silently pass for the wrong reason.
        const adapterFile = frameworkFiles.find((path) => path.endsWith(ADAPTER_FILE_RELATIVE_PATH));
        expect(adapterFile).toBeDefined();

        // Anti-vacuous, direction two: the adapter genuinely contains
        // the import being banned elsewhere. If pg imports vanished
        // entirely (a driver rewrite), this guard should be revisited
        // rather than pass as an accident.
        expect(containsBannedImport(readFileSync(adapterFile as string, "utf8"))).toBe(true);

        const offenders: string[] = [];

        for (const filePath of frameworkFiles)
        {
            const relativePath = relative(MODULES_ROOT, filePath);

            if (relativePath === ADAPTER_FILE_RELATIVE_PATH)
            {
                continue;
            }

            if (containsBannedImport(readFileSync(filePath, "utf8")))
            {
                offenders.push(relativePath);
            }
        }

        // If this test ever fails, the fix is one of two things:
        //   1. Route the new need through PgClientAdapter (or the
        //      driver contracts above it) as a Voltis-shaped method.
        //   2. If a second engine is landing, give it its own single
        //      adapter file and its own containment entry here — one
        //      adapter per driver library, never scattered imports.
        // Adding a file to an exclusion list is NOT a valid fix — it
        // defeats the entire purpose of this guard.
        expect(offenders).toEqual([]);
    });
});
