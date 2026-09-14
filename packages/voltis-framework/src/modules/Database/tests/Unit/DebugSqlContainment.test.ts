import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";

/**
 * `toDebugSql()` renders bound VALUES into SQL text. It is a
 * developer-invoked debugging aid and it lives OUTSIDE the log
 * system: the framework's own log lines carry statement text and a
 * parameter count, never a value, and `dump()` writes exactly that
 * much. The rendered form is only ever produced by a caller who asked
 * for it by its greppable name.
 *
 * So no framework code path may call it. A single call inside the
 * module — a helpful-looking debug line, a message that "shows the
 * query" — would put every bound value into an operator's log stream
 * and quietly break the redaction guarantee the whole module rests
 * on. This scan is what keeps that from being a review-only rule.
 *
 * Userland calling it is the point of its existing, and userland is
 * outside this scan.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The definition site, which necessarily names itself. */
const DEFINITION_FILE = "Database/Query/Builders/StatementBuilder.ts";

const DEBUG_SQL_CALL_PATTERN = /\.toDebugSql\s*\(/g;

function collectTypeScriptFiles(directory: string): readonly string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory))
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            // Test trees call it deliberately — asserting what it
            // renders is how its own suite works.
            if (entry === "tests")
            {
                continue;
            }

            files.push(...collectTypeScriptFiles(fullPath));
            continue;
        }

        if (entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

function callSitesOutsideTheDefinition(): readonly string[]
{
    const callSites: string[] = [];

    for (const filePath of collectTypeScriptFiles(MODULES_ROOT))
    {
        const readablePath = relative(MODULES_ROOT, filePath).split(sep).join("/");

        if (readablePath === DEFINITION_FILE)
        {
            continue;
        }

        readFileSync(filePath, "utf-8").split("\n").forEach((line, lineIndex) =>
        {
            const trimmed = line.trim();

            // A docblock naming the method is prose, not a call.
            if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*"))
            {
                return;
            }

            if (DEBUG_SQL_CALL_PATTERN.test(line))
            {
                callSites.push(`${readablePath}:${lineIndex + 1}`);
            }

            DEBUG_SQL_CALL_PATTERN.lastIndex = 0;
        });
    }

    return callSites;
}

describe("the value-rendering debug surface stays out of framework code", () => {
    test("the scan reaches the real module tree", () => {
        // Without this a wrong root would report no call sites forever.
        const scannedFiles = collectTypeScriptFiles(MODULES_ROOT);

        expect(scannedFiles.length).toBeGreaterThan(100);
        expect(scannedFiles.some((filePath) => filePath.endsWith(DEFINITION_FILE.split("/").join(sep)))).toBe(true);
    });

    test("the scanner recognises a call and ignores prose", () => {
        expect(DEBUG_SQL_CALL_PATTERN.test("        return this.toDebugSql();")).toBe(true);
        DEBUG_SQL_CALL_PATTERN.lastIndex = 0;
        expect(DEBUG_SQL_CALL_PATTERN.test("const rendered = builder.toDebugSql ();")).toBe(true);
        DEBUG_SQL_CALL_PATTERN.lastIndex = 0;
        expect(DEBUG_SQL_CALL_PATTERN.test("toDebugSqlSomethingElse(")).toBe(false);
        DEBUG_SQL_CALL_PATTERN.lastIndex = 0;
    });

    test("no framework file outside the definition renders values into SQL", () => {
        expect(callSitesOutsideTheDefinition()).toEqual([]);
    });
});
