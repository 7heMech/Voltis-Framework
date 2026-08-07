import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join as joinPath, relative as relativePath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Convention drift guard over the real committed fixture tree: every
 * override file under a `fixtures/<scenario>/overrides/` directory starts
 * with a `// Composed over \`<base>\` as \`<app-relative-path>\`.` header
 * line, per the feature-testing rules.
 *
 * The header is load-bearing — a path-form override's path names its
 * destination, but only the header names the BASE the scenario composes
 * over. The guard exists because override files routinely arrive by file
 * MOVE rather than edit, and a move preserves bytes: nothing else fails
 * when a moved file lands without the header, so without this scan the
 * convention erodes silently one relocation at a time.
 */

const FIXTURES_ROOT_PATH = fileURLToPath(new URL("../fixtures", import.meta.url));
// The load-bearing parts are the base name and the destination path; a
// trailing note after the closing backtick (e.g. "(the base carries none).")
// is legitimate.
const OVERRIDE_HEADER_PATTERN = /^\/\/ Composed over `[^`]+` as `[^`]+`/;

function collectOverrideFilePaths(): string[]
{
    const overrideFilePaths: string[] = [];

    for (const fixtureEntry of readdirSync(FIXTURES_ROOT_PATH, { withFileTypes: true }))
    {
        if (fixtureEntry.isDirectory() === false)
        {
            continue;
        }

        const overridesDirectoryPath = joinPath(FIXTURES_ROOT_PATH, fixtureEntry.name, "overrides");

        // A fixture with no overrides/ directory is a committed app, not a
        // composition area — nothing for this guard to check there.
        if (existsSync(overridesDirectoryPath) === false)
        {
            continue;
        }

        const overrideEntries = readdirSync(overridesDirectoryPath, { recursive: true }) as string[];

        for (const overrideEntry of overrideEntries)
        {
            if (overrideEntry.endsWith(".ts"))
            {
                overrideFilePaths.push(joinPath(overridesDirectoryPath, overrideEntry));
            }
        }
    }

    return overrideFilePaths;
}

describe("Override file convention — the composed-over header", () => {
    test("every .ts file under a fixtures/*/overrides/ tree starts with the composed-over header", () => {
        const overrideFilePaths = collectOverrideFilePaths();

        // Guards the guard: if the fixtures layout ever moves and the scan
        // finds nothing, fail loudly here rather than passing vacuously.
        expect(overrideFilePaths.length).toBeGreaterThan(0);

        const filesMissingHeader = overrideFilePaths.filter((overrideFilePath) => {
            const firstLine = readFileSync(overrideFilePath, "utf-8").split("\n", 1)[0] ?? "";

            return OVERRIDE_HEADER_PATTERN.test(firstLine) === false;
        });

        expect(
            filesMissingHeader.map((filePath) => relativePath(FIXTURES_ROOT_PATH, filePath))
        ).toEqual([]);
    });
});
