import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { SourcePositionFrame } from "#voltis/modules/System/SourcePositionFrame";

/**
 * A file Bun cannot parse fails the boot with a message that names no
 * file ("Unexpected ;") and no stack, so the place is drawn from the
 * error's `position`: the file, line and column, then the line of code,
 * read from the file, with a marker under the column. The errors here
 * are Bun's own, from importing a broken file written to a temporary
 * folder, so the frame is pinned against what Bun really gives; the
 * shapes Bun does not give are built by hand, over files written the
 * same way.
 */

const MARKER_LINE_PATTERN = /^ *\| ( *)(\^+)$/u;

/** A path no case writes, for the positions whose file is never read. */
const FILE = "/app/modules/Calendar/CalendarModule.ts";

describe("SourcePositionFrame", () =>
{
    let sourceFolder: string;

    beforeEach(() =>
    {
        sourceFolder = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-source-frame-")));
    });

    afterEach(() =>
    {
        rmSync(sourceFolder, { recursive: true, force: true });
    });

    /** Writes `source` to a file in the case's folder and returns its path. */
    function writeSourceFile(fileName: string, source: string): string
    {
        const path = joinPath(sourceFolder, fileName);

        writeFileSync(path, source, "utf-8");

        return path;
    }

    /** What Bun throws when it imports `source`, which a case writes broken on purpose. */
    async function errorFromImporting(fileName: string, source: string): Promise<{ readonly error: unknown; readonly path: string }>
    {
        const path = writeSourceFile(fileName, source);

        try
        {
            await import(path);
        }
        catch (importError)
        {
            return { error: importError, path: path };
        }

        throw new Error(`Importing ${fileName} was expected to fail.`);
    }

    /** The marker's indent and width, read off the frame's last line. */
    function markerOf(frame: readonly string[]): { readonly indent: number; readonly width: number }
    {
        const markerMatch = MARKER_LINE_PATTERN.exec(frame.at(-1) ?? "");

        if (markerMatch === null)
        {
            throw new Error(`The frame's last line holds no marker: ${JSON.stringify(frame.at(-1))}`);
        }

        return { indent: markerMatch[1]?.length ?? 0, width: markerMatch[2]?.length ?? 0 };
    }

    /** The character of the drawn line that the marker's first `^` sits under, for a line of narrow characters. */
    function characterAboveMarker(frame: readonly string[]): string
    {
        const markerAt = (frame[3] ?? "").indexOf("^");

        return markerAt === -1 ? "" : (frame[2] ?? "").charAt(markerAt);
    }

    describe("Bun's own errors", () =>
    {
        test("a syntax error is drawn as its file, line and column, the line of code, and a marker under the column", async () =>
        {
            const { error, path } = await errorFromImporting("syntax.ts", "export const a = 1;\nexport const b = (;\n");

            expect(SourcePositionFrame.linesFor(error)).toEqual([
                `at ${path}:2:19`,
                "",
                "2 | export const b = (;",
                `  | ${" ".repeat(18)}^`,
            ]);
        });

        test("the marker is as wide as the code the error points at", async () =>
        {
            const { error } = await errorFromImporting("twice.ts", "const twice = 1;\nconst twice = 2;\nexport {};\n");
            const frame = SourcePositionFrame.linesFor(error) ?? [];

            expect(frame[2]).toBe("2 | const twice = 2;");
            expect(markerOf(frame)).toEqual({ indent: 6, width: 5 });
        });

        test("a tab before the column is drawn as four spaces, in the line and in the marker's indent alike", async () =>
        {
            const { error } = await errorFromImporting("tab.ts", "export const x = 1;\n\tconst y = (;\n");
            const frame = SourcePositionFrame.linesFor(error) ?? [];

            expect(frame[2]).toBe("2 |     const y = (;");
            expect(markerOf(frame).indent).toBe("    const y = (".length);
        });

        test("a wide character before the column is measured by its width on screen, so the marker stays under the column", async () =>
        {
            const { error } = await errorFromImporting("wide.ts", "export const s = \"\u65e5\u672c\u8a9e\";  const z = (;\n");
            const frame = SourcePositionFrame.linesFor(error) ?? [];
            const before = "export const s = \"\u65e5\u672c\u8a9e\";  const z = (";

            expect(frame[2]).toBe(`1 | ${before};`);
            expect(markerOf(frame).indent).toBe(Bun.stringWidth(before));
            expect(markerOf(frame).indent).toBe(before.length + 3);
        });

        test("an error on a line long enough for Bun to cut its own copy of it is drawn from the file, with the marker under the error", async () =>
        {
            // With more than 80 bytes of the line after the error, Bun's
            // lineText is a window of it that starts 40 bytes before the
            // error, while the column counts from the start of the whole
            // line.
            const before = `export const s = "${"a".repeat(200)}"; const z = (`;
            const { error, path } = await errorFromImporting("long.ts", `export const a = 1;\n${before};${"x".repeat(100)}\n`);
            const frame = SourcePositionFrame.linesFor(error) ?? [];

            expect(frame[0]).toBe(`at ${path}:2:${before.length + 1}`);
            expect(frame[2]).toBe(`2 | \u2026${before.slice(-60)};${"x".repeat(60)}\u2026`);
            expect(characterAboveMarker(frame)).toBe(";");
        });

        test.each([
            ["a line feed", "\n"],
            ["a carriage return and a line feed", "\r\n"],
            ["a carriage return alone", "\r"],
        ])("lines ended by %s are counted as Bun counts them, so the line drawn is the one the error is on", async (_label, lineEnd) =>
        {
            const { error } = await errorFromImporting("line-ends.ts", ["export const a = 1;", "export const c = 2;", "export const b = (;", ""].join(lineEnd));

            expect((SourcePositionFrame.linesFor(error) ?? [])[2]).toBe("3 | export const b = (;");
        });

        test.each([
            ["a line separator", "\u2028"],
            ["a paragraph separator", "\u2029"],
        ])("%s inside a string ends a line for Bun, so it ends one here and the line drawn is still the one the error is on", async (_label, separator) =>
        {
            const { error } = await errorFromImporting("separator.ts", `export const s = "a${separator}b";\nexport const b = (;\n`);
            const frame = SourcePositionFrame.linesFor(error) ?? [];

            expect(frame[0]).toEndWith(":3:19");
            expect(frame[2]).toBe("3 | export const b = (;");
            expect(characterAboveMarker(frame)).toBe(";");
        });

        test("a byte order mark at the start of the file is left out, as Bun leaves it out of the column", async () =>
        {
            const { error } = await errorFromImporting("bom.ts", "\ufeffexport const b = (;\n");
            const frame = SourcePositionFrame.linesFor(error) ?? [];

            expect(frame[0]).toEndWith(":1:19");
            expect(frame[2]).toBe("1 | export const b = (;");
            expect(characterAboveMarker(frame)).toBe(";");
        });
    });

    describe("positions built by hand", () =>
    {
        /** Writes `source` to a file and draws the frame for an error that points into it. */
        function frameOver(source: string, position: Readonly<Record<string, unknown>>): readonly string[]
        {
            const path = writeSourceFile("source.ts", source);

            return SourcePositionFrame.linesFor({ message: "Unexpected ;", position: { file: path, ...position } }) ?? [];
        }

        function frameFor(position: Readonly<Record<string, unknown>>): readonly string[] | null
        {
            return SourcePositionFrame.linesFor({ message: "Unexpected ;", position: position });
        }

        test("a column past the end of the line puts the marker just after its last character", () =>
        {
            const frame = frameOver("export const x = 1;\n\nexport const a = (\n", { line: 3, column: 50, length: 1 });

            expect(frame[2]).toBe("3 | export const a = (");
            expect(markerOf(frame)).toEqual({ indent: "export const a = (".length, width: 1 });
        });

        test("a long line is cut to sixty characters on each side of the column, marked where it was cut", () =>
        {
            const frame = frameOver(`${"a".repeat(100)}(;${"c".repeat(100)}\n`, { line: 1, column: 101, length: 1 });

            expect(frame[2]).toBe(`1 | \u2026${"a".repeat(60)}(${";" + "c".repeat(59)}\u2026`);
            expect(markerOf(frame)).toEqual({ indent: 61, width: 1 });
        });

        test("a line number of several digits widens the gutter on both lines", () =>
        {
            const frame = frameOver(`${"\n".repeat(1041)}(;\n`, { line: 1042, column: 1, length: 1 });

            expect(frame.slice(2)).toEqual(["1042 | (;", "     | ^"]);
        });

        test.each([
            ["a line of code that is not the file's", { lineText: "a line Bun did not read" }],
            ["no line of code", {}],
            ["a line of code that is not text", { lineText: 42 }],
        ])("with %s, the line drawn is the one the file holds", (_label, change) =>
        {
            const frame = frameOver("export const a = 1;\nexport const b = (;\n", { line: 2, column: 19, length: 1, ...change });

            expect(frame[2]).toBe("2 | export const b = (;");
            expect(characterAboveMarker(frame)).toBe(";");
        });

        test.each([
            ["a column of zero", { column: 0 }],
            ["a negative column", { column: -3 }],
            ["a column that is not whole", { column: 1.5 }],
            ["a column written as text", { column: "4" }],
            ["no column", { column: undefined }],
        ])("with %s, the frame is the location alone, with no column", (_label, change) =>
        {
            expect(frameFor({ file: FILE, line: 7, length: 1, ...change })).toEqual([`at ${FILE}:7`]);
        });

        test.each([
            ["a file that does not exist", () => FILE, 7],
            ["a folder", () => sourceFolder, 1],
            ["a device, which is not a regular file and is never read", () => "/dev/null", 1],
            ["a file with fewer lines", () => writeSourceFile("short.ts", "export const a = 1;\nexport const b = 2;\n"), 9],
        ])("when the line of code cannot be read from %s, the frame is the location with its column", (_label, fileOf, line) =>
        {
            const file = fileOf();

            expect(frameFor({ file: file, line: line, column: 4, length: 1 })).toEqual([`at ${file}:${line}:4`]);
        });

        test.each([
            ["zero", 0],
            ["negative", -2],
            ["not whole", 2.5],
            ["text", "3"],
            ["missing", undefined],
        ])("a length that is %s is taken as one character", (_label, length) =>
        {
            const frame = frameOver("const a = 1;\n", { line: 1, column: 1, length: length });

            expect(markerOf(frame)).toEqual({ indent: 0, width: 1 });
        });

        test.each([
            ["a number", 7],
            ["text", "Unexpected ;"],
            ["null", null],
            ["undefined", undefined],
        ])("an error that is %s has no frame", (_label, error) =>
        {
            expect(SourcePositionFrame.linesFor(error)).toBeNull();
        });

        test.each([
            ["no position", {}],
            ["a position of null", { position: null }],
            ["a position that is text", { position: "syntax.ts:2:19" }],
            ["no file", { position: { line: 2, column: 19, lineText: "(;" } }],
            ["an empty file", { position: { file: "", line: 2 } }],
            ["a file that is not text", { position: { file: 5, line: 2 } }],
            ["a line of zero", { position: { file: FILE, line: 0 } }],
            ["a line that is not whole", { position: { file: FILE, line: 2.5 } }],
            ["a line written as text", { position: { file: FILE, line: "2" } }],
            ["a line past the largest safe integer", { position: { file: FILE, line: Number.MAX_SAFE_INTEGER + 2 } }],
            ["a line of NaN", { position: { file: FILE, line: Number.NaN } }],
        ])("an error with %s has no frame", (_label, error) =>
        {
            expect(SourcePositionFrame.linesFor(error)).toBeNull();
        });

        test("control characters are removed from the path and the code, and the marker still lines up under the column", () =>
        {
            const path = writeSourceFile("a\u001b]0;owned\u0007.ts", "const \u001b[2Jx = (;\n");
            const frame = SourcePositionFrame.linesFor({
                message: "Unexpected ;",
                // The column is the opening bracket's, counted with the
                // escape sequence in place.
                position: { file: path, line: 1, column: 15, length: 1 },
            }) ?? [];

            expect(frame[0]).toBe(`at ${joinPath(sourceFolder, "a]0;owned.ts")}:1:15`);
            expect(frame[2]).toBe("1 | const [2Jx = (;");
            expect(markerOf(frame).indent).toBe("const [2Jx = ".length);
            expect(frame.join("\n")).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
        });
    });
});
