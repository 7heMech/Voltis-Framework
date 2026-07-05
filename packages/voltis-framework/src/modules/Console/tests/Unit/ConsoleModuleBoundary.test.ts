import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * This test file pins the **architectural invariant** that the Console
 * module never reaches into the Http module: the console channel is a
 * sibling of HTTP, not a client of it. The two channels share only the
 * channel-agnostic ExceptionHandling primitives; anything HTTP-shaped
 * a console feature needs is a design smell, not a missing import.
 *
 * Real-source scan, same shape as the Validation module's
 * `DateTimeFieldParserBoundary` guard: walk the actual module tree so
 * any future drift fails loudly here instead of shipping silently.
 *
 * Note the generator stubs (`Generators/Stubs/*.ts`) legitimately
 * contain the text `voltis/http` inside template STRING LITERALS —
 * that is generated userland code, not a framework-internal import,
 * and the userland alias differs from the internal
 * `@voltis/modules/Http` prefix this guard bans.
 */

const CONSOLE_MODULE_ROOT = new URL("../../", import.meta.url).pathname;

const FORBIDDEN_IMPORT_PREFIX = "@voltis/modules/Http";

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
            // Skip the tests directory — tests may legitimately import
            // across module boundaries to verify them.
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

describe("Console → Http module boundary", () => {
    test("no Console source file references @voltis/modules/Http — the console channel is not an HTTP client", () => {
        const consoleFiles = collectTypeScriptFiles(CONSOLE_MODULE_ROOT);

        // Sanity check the scanner: the kernel must be in the walked
        // set, otherwise a moved root would let this test silently
        // pass over nothing.
        const kernelFile = consoleFiles.find((path) => path.endsWith(join("Console", "ConsoleKernel.ts")));
        expect(kernelFile).toBeDefined();

        const offenders: string[] = [];

        for (const filePath of consoleFiles)
        {
            const source = readFileSync(filePath, "utf8");

            if (source.includes(FORBIDDEN_IMPORT_PREFIX))
            {
                offenders.push(relative(CONSOLE_MODULE_ROOT, filePath));
            }
        }

        // If this test ever fails, the fix is to remove the HTTP
        // dependency — move shared behaviour into a channel-agnostic
        // module (as ExceptionHandling already is) or reshape the
        // feature so the console does not need HTTP types. Adding an
        // exclusion list here is NOT a valid fix — it defeats the
        // entire purpose of this guard.
        expect(offenders).toEqual([]);
    });
});
