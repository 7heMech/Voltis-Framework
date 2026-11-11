import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Framework code describes a thrown value through `ThrownValueDescriber`,
 * never by hand. The hand-written forms read fine and fail on the values
 * they exist to handle: `String()` throws for a prototype-less object and
 * for one whose `toString()` throws, so the code describing one failure
 * raised a second, inside the handler meant to answer the first. A queue
 * worker that did so crashed, as did every worker that reserved the same
 * job after it.
 *
 * The scan reads the framework's own source under `src/modules/`, its
 * tests and fixtures excluded, since a test may build these forms to show
 * what they do.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The one file that may spell the forms out: the describer, which replaces them. */
const DESCRIBER_PATH = join("ExceptionHandling", "ThrownValueDescriber.ts");

/**
 * `x instanceof Error ? x.message : String(x)` and its stack sibling,
 * across line breaks, for any expression `x`.
 */
const HAND_WRITTEN_DESCRIBE_FORMS: readonly RegExp[] = [
    /([\w$.]+) instanceof Error\s*\?\s*\1\.message\s*:\s*String\(\1\)/u,
    /([\w$.]+) instanceof Error\s*\?\s*\1\.stack\s*:\s*undefined/u,
    /([\w$.]+) instanceof Error && \1\.stack !== undefined/u,
];

function collectSourceFiles(directory: string): readonly string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory))
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            if (entry === "tests" || entry === "fixtures")
            {
                continue;
            }

            files.push(...collectSourceFiles(fullPath));
            continue;
        }

        if (entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

describe("ThrownValueDescriber containment", () =>
{
    test("no framework source describes a thrown value by hand, outside the describer itself", () =>
    {
        const sourceFiles = collectSourceFiles(MODULES_ROOT);
        const offenders = sourceFiles
            .map((filePath) => relative(MODULES_ROOT, filePath))
            .filter((relativePath) => relativePath !== DESCRIBER_PATH)
            .filter((relativePath) =>
            {
                const source = readFileSync(join(MODULES_ROOT, relativePath), "utf-8");

                return HAND_WRITTEN_DESCRIBE_FORMS.some((form) => form.test(source));
            });

        // Anti-vacuous: the scan reaches the module tree, and finds the
        // describer it exempts.
        expect(sourceFiles.length).toBeGreaterThan(500);
        expect(sourceFiles.map((filePath) => relative(MODULES_ROOT, filePath))).toContain(DESCRIBER_PATH);
        expect(offenders).toEqual([]);
    });

    test("each form the scan looks for matches the hand-written code it stands for, so a scan that matches nothing proves something", () =>
    {
        const handWritten = [
            "error instanceof Error ? error.message : String(error)",
            "raced.ending.error instanceof Error\n    ? raced.ending.error.message\n    : String(raced.ending.error)",
            "failure instanceof Error ? failure.stack : undefined",
            "error instanceof Error && error.stack !== undefined",
        ];

        for (const sample of handWritten)
        {
            expect(HAND_WRITTEN_DESCRIBE_FORMS.some((form) => form.test(sample))).toBe(true);
        }
    });
});
