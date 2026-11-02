import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";

/**
 * No source file carries a RAW control byte. The rule is about the
 * accident, never the technique: testing NUL, DEL or a lone surrogate
 * is exactly the kind of type-domain probe the suites are asked for,
 * and the escape form (`"\x00"`, `"\x7F"`, `"\uD800"`) is byte-for-byte
 * identical at runtime.
 *
 * What a raw byte costs is the file itself. A NUL makes git classify
 * the WHOLE file as binary — no diff hunks, "binary file not shown",
 * no line to anchor a review comment to. The rest are quieter and
 * arguably worse: invisible in every viewer, indistinguishable from a
 * typo, and silently mangled by any tool that normalises text. Either
 * way the escape form is identical at runtime, so there is nothing to
 * trade off — which is why this is a scan rather than a review habit.
 *
 * The scan is framework-wide because the accident is: it costs one
 * paste anywhere. It reads the module tree under `src/modules/`, its
 * tests included, and the feature tier under `tests/Feature/`. Fixture
 * trees are excluded — a committed binary asset under `fixtures/` is a
 * deliberate, browsable thing.
 */

const PACKAGE_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FEATURE_ROOT = fileURLToPath(new URL("../../../../../tests/Feature/", import.meta.url));
const SCAN_ROOTS: readonly string[] = [MODULES_ROOT, FEATURE_ROOT];

/**
 * Every C0 control except tab, newline and carriage return, plus DEL
 * and the byte-order mark. Written as a class of escapes so this file
 * stays plain text itself.
 */
const RAW_CONTROL_BYTE_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFEFF]/;

const SCANNED_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".json", ".md"];

function collectScannableFiles(directory: string): readonly string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory))
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            if (entry === "fixtures")
            {
                continue;
            }

            files.push(...collectScannableFiles(fullPath));
            continue;
        }

        if (SCANNED_EXTENSIONS.some((extension) => entry.endsWith(extension)))
        {
            files.push(fullPath);
        }
    }

    return files;
}

/** Every file the scan reads, under each of its roots. */
function scannedFiles(): readonly string[]
{
    return SCAN_ROOTS.flatMap((scanRoot) => collectScannableFiles(scanRoot));
}

function filesCarryingRawControlBytes(): readonly string[]
{
    const offenders: string[] = [];

    for (const filePath of scannedFiles())
    {
        const readablePath = relative(PACKAGE_ROOT, filePath).split(sep).join("/");

        readFileSync(filePath, "utf-8").split("\n").forEach((line, lineIndex) =>
        {
            if (RAW_CONTROL_BYTE_PATTERN.test(line))
            {
                offenders.push(`${readablePath}:${lineIndex + 1}`);
            }
        });
    }

    return offenders;
}

describe("no source file carries a raw control byte", () => {
    test("the scan reaches the whole module tree", () => {
        // Without this, a wrong root would report a clean tree forever.
        expect(collectScannableFiles(MODULES_ROOT).length).toBeGreaterThan(500);
    });

    test("the scan reaches the feature tier, its suites and their support, and leaves its fixture trees out", () => {
        const featureFiles = scannedFiles()
            .map((filePath) => relative(PACKAGE_ROOT, filePath).split(sep).join("/"))
            .filter((filePath) => filePath.startsWith("tests/Feature/"));

        expect(featureFiles).toEqual(expect.arrayContaining([
            "tests/Feature/Http/UnitOfWorkRequestEnd.feature.test.ts",
            "tests/Feature/Support/LogFileReader.ts",
        ]));
        expect(featureFiles.some((filePath) => filePath.includes("/fixtures/"))).toBe(false);
    });

    test("the pattern catches the bytes it is for, and passes the ones text is made of", () => {
        // Built at RUNTIME from character codes, so this file's own
        // bytes stay printable while the check is exercised on the
        // real thing.
        for (const controlCode of [0x00, 0x07, 0x08, 0x0B, 0x0C, 0x1B, 0x7F, 0xFEFF])
        {
            expect(RAW_CONTROL_BYTE_PATTERN.test(`before${String.fromCharCode(controlCode)}after`)).toBe(true);
        }

        for (const textCode of [0x09, 0x0A, 0x0D, 0x20, 0x41])
        {
            expect(RAW_CONTROL_BYTE_PATTERN.test(`before${String.fromCharCode(textCode)}after`)).toBe(false);
        }

        // The escape form is what a test writes, and it is not a raw
        // byte in the file — the source carries a backslash and an x.
        expect(RAW_CONTROL_BYTE_PATTERN.test("const nul = \"\\x00\";")).toBe(false);
    });

    test("every file is plain text", () => {
        expect(filesCarryingRawControlBytes()).toEqual([]);
    });
});
