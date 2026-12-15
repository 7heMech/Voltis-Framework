import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";

/**
 * No source file carries a RAW control byte or invisible character. The
 * rule is about the accident, never the technique: testing NUL, DEL, a
 * zero-width joiner or a lone surrogate is exactly the kind of
 * type-domain probe the suites are asked for, and the escape form
 * (`"\x00"`, `"\x7F"`, `"\u200D"`, `"\uD800"`) is byte-for-byte identical
 * at runtime.
 *
 * What a raw byte costs is the file itself. A NUL makes git classify
 * the WHOLE file as binary — no diff hunks, "binary file not shown",
 * no line to anchor a review comment to. The rest are quieter and
 * arguably worse: invisible in every viewer, indistinguishable from a
 * typo, and silently mangled by any tool that normalises text. A
 * bidirectional control can make code read differently from what it
 * does, and an editor flags the line and paragraph separators as
 * unusual line terminators. Either way the escape form is identical at
 * runtime, so there is nothing to trade off — which is why this is a
 * scan rather than a review habit.
 *
 * The scan is framework-wide because the accident is: it costs one
 * paste anywhere. It reads the module tree under `src/modules/`, its
 * tests included, the feature tier under `tests/Feature/`, the AI
 * guidance under `agents/`, and the `create-voltis` command's entry,
 * source and tests. Fixture
 * trees are excluded — a committed binary asset under `fixtures/` is a
 * deliberate, browsable thing.
 */

const PACKAGE_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FEATURE_ROOT = fileURLToPath(new URL("../../../../../tests/Feature/", import.meta.url));
const CREATE_VOLTIS_ROOTS: readonly string[] = ["bin", "src", "tests"].map((folderName) =>
{
    return fileURLToPath(new URL(`../../../../../../create-voltis/${folderName}/`, import.meta.url));
});
const AGENTS_ROOT = fileURLToPath(new URL("../../../../../agents/", import.meta.url));
const SCAN_ROOTS: readonly string[] = [MODULES_ROOT, FEATURE_ROOT, AGENTS_ROOT, ...CREATE_VOLTIS_ROOTS];

/**
 * Every C0 control except tab, newline and carriage return; DEL and the
 * C1 controls; every format character (`\p{Cf}`: zero-width characters,
 * the bidirectional controls, the soft hyphen, the byte-order mark, the
 * tag characters); and the line and paragraph separators. Written as a
 * class of escapes so this file stays plain text itself.
 */
const RAW_CONTROL_BYTE_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\p{Cf}\u2028\u2029]/u;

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

describe("no source file carries a raw control byte or invisible character", () => {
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

    test("the scan reaches the AI guidance the package ships, its entry and its rule files", () => {
        const guidanceFiles = scannedFiles()
            .map((filePath) => relative(PACKAGE_ROOT, filePath).split(sep).join("/"))
            .filter((filePath) => filePath.startsWith("agents/"));

        expect(guidanceFiles).toEqual(expect.arrayContaining([
            "agents/README.md",
            "agents/rules/voltis-app-structure.md",
        ]));
    });

    test("the scan reaches the create-voltis command's entry, its source and its tests", () => {
        const commandFiles = scannedFiles()
            .map((filePath) => relative(PACKAGE_ROOT, filePath).split(sep).join("/"))
            .filter((filePath) => filePath.startsWith("../create-voltis/"));

        expect(commandFiles).toEqual(expect.arrayContaining([
            "../create-voltis/bin/create-voltis.ts",
            "../create-voltis/src/CreateVoltisCommand.ts",
            "../create-voltis/tests/CreateVoltisCommand.test.ts",
        ]));
    });

    test("the pattern catches the bytes it is for, and passes the ones text is made of", () => {
        // Built at RUNTIME from code points, so this file's own bytes
        // stay printable while the check is exercised on the real thing.
        for (const controlCode of [0x00, 0x07, 0x08, 0x0B, 0x0C, 0x1B, 0x7F, 0xFEFF])
        {
            expect(RAW_CONTROL_BYTE_PATTERN.test(`before${String.fromCodePoint(controlCode)}after`)).toBe(true);
        }

        for (const textCode of [0x09, 0x0A, 0x0D, 0x20, 0x41])
        {
            expect(RAW_CONTROL_BYTE_PATTERN.test(`before${String.fromCodePoint(textCode)}after`)).toBe(false);
        }
    });

    // Regression: the scan covered C0 controls, DEL and the byte-order mark
    // alone, so a raw line separator, a zero-width space and a right-to-left
    // override reached test files, and an editor flagged the separators as
    // unusual line terminators.
    test("the pattern catches the invisible characters an editor shows as nothing or as a line break, and passes visible text around them", () => {
        const invisibleCodes = [
            0x85, // the C1 next-line control
            0x9B, // the C1 control sequence introducer
            0xAD, // a soft hyphen
            0x200B, // a zero-width space
            0x200D, // a zero-width joiner
            0x200E, // a left-to-right mark
            0x202E, // a right-to-left override
            0x2060, // a word joiner
            0x2067, // a right-to-left isolate
            0x2028, // the line separator
            0x2029, // the paragraph separator
            0xE0041, // a tag character, outside the basic plane
        ];

        for (const invisibleCode of invisibleCodes)
        {
            expect(RAW_CONTROL_BYTE_PATTERN.test(`before${String.fromCodePoint(invisibleCode)}after`)).toBe(true);
        }

        const visibleCodes = [
            0xA0, // a no-break space, which an editor shows as a space
            0xE9, // an accented letter
            0x301, // a combining accent, drawn on the letter before it
            0xFE0F, // the emoji variation selector, part of many emoji
            0x1F468, // an emoji, a surrogate pair in a string
        ];

        for (const visibleCode of visibleCodes)
        {
            expect(RAW_CONTROL_BYTE_PATTERN.test(`before${String.fromCodePoint(visibleCode)}after`)).toBe(false);
        }

        // The escape form is what a test writes, and it is not a raw
        // byte in the file — the source carries a backslash and an x.
        expect(RAW_CONTROL_BYTE_PATTERN.test("const nul = \"\\x00\";")).toBe(false);
        expect(RAW_CONTROL_BYTE_PATTERN.test("const joiner = \"\\u200D\";")).toBe(false);
    });

    test("every file is plain text", () => {
        expect(filesCarryingRawControlBytes()).toEqual([]);
    });
});
