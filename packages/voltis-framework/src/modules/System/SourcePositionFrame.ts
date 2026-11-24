import { readFileSync, statSync } from "node:fs";

import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";

/**
 * The place in a source file an error points at, drawn for the terminal:
 * the file with its line and column, then that line of code with a
 * marker under the column.
 *
 * Bun throws an error with a `position` when a file it loads cannot be
 * parsed or compiled, as with a syntax error or a name declared twice:
 * the `file`, its `line` counted from 1, its `column` counted from 1 in
 * UTF-16 code units from the start of that line, and the `length` of
 * the code the error points at. An error with no `position`, or one that
 * is not that shape, has no frame.
 *
 * - **The line of code is read from the file.** Bun's own `lineText` is
 *   not used: when more than 80 bytes of a line follow the error, Bun
 *   cuts it to about 120 bytes, from 40 bytes before the error, while
 *   the column still counts from the start of the whole line, so the
 *   two cannot be put together. The file is read only when
 *   a frame is drawn, which is after a boot has already failed, and the
 *   line is found the way Bun counts lines: a line ends at a line feed,
 *   a carriage return, both together, or a line or paragraph separator,
 *   and a byte order mark at the start of the file is not counted in
 *   the column. The line is drawn as the file holds it when the frame is
 *   drawn, so a file saved again since Bun read it shows its new line.
 * - **What cannot be read is left out.** When the file is not a regular
 *   file, cannot be read, or has no such line, the frame is the location
 *   alone.
 * - **What is shown is sanitised.** The path and the line of code come
 *   from a file on disk, so every control character is removed before
 *   they reach the terminal.
 * - **The marker lines up.** A tab is drawn as four spaces in the line
 *   and in the marker's indent alike, whatever the terminal's tab stops,
 *   and the indent is measured by each character's width on screen, so
 *   a wide character before the column, such as a Chinese character or
 *   an emoji, does not push the marker out of line.
 * - **A long line is cut** to the code around the column, as the line
 *   of a bundled file can run to thousands of characters, with `…`
 *   where it was cut.
 */
export class SourcePositionFrame
{
    public static readonly displayName: string = "SourcePositionFrame";

    private static readonly TAB_AS_SPACES: string = "    ";

    /** How many characters of the line are shown on each side of the column before it is cut. */
    private static readonly MAXIMUM_CONTEXT_CHARACTERS: number = 60;

    private static readonly CUT_MARK: string = "…";

    private static readonly MARKER: string = "^";

    /** The line terminators JavaScript source is split on, which are the ones Bun counts lines by. */
    private static readonly LINE_TERMINATOR: RegExp = /\r\n|[\n\r\u2028\u2029]/u;

    private static readonly BYTE_ORDER_MARK: string = "\uFEFF";

    /**
     * The frame's lines, with no indent of their own, or `null` when the
     * error points at no place in a file. When the error names the file
     * and the line but not a usable column, the frame is the location
     * line alone, and so it is, with the column, when the line of code
     * cannot be read from the file.
     */
    public static linesFor(error: unknown): readonly string[] | null
    {
        const position = SourcePositionFrame.readPosition(error);

        if (position === null)
        {
            return null;
        }

        const file = ControlCharacterSanitiser.sanitise(position.file);

        if (position.column === null)
        {
            return [`at ${file}:${position.line}`];
        }

        const location = `at ${file}:${position.line}:${position.column}`;
        const codeLine = SourcePositionFrame.readCodeLine(position.file, position.line);

        if (codeLine === null)
        {
            return [location];
        }

        return [
            location,
            "",
            ...SourcePositionFrame.drawCodeLine(position.line, position.column, codeLine, position.length),
        ];
    }

    /**
     * The error's `position`, rebuilt from the fields read, or `null`
     * when it has none or the file and the line are not usable. The
     * column and the length are each dropped on their own when they are
     * not usable, since the location can still be shown without them.
     */
    private static readPosition(error: unknown): {
        readonly file: string;
        readonly line: number;
        readonly column: number | null;
        readonly length: number;
    } | null
    {
        if (typeof error !== "object" || error === null)
        {
            return null;
        }

        const position: unknown = (error as { readonly position?: unknown }).position;

        if (typeof position !== "object" || position === null)
        {
            return null;
        }

        const { file, line, column, length } = position as Record<string, unknown>;

        if (typeof file !== "string" || file === "" || SourcePositionFrame.isWholeNumberFrom(line, 1) === false)
        {
            return null;
        }

        return {
            file: file,
            line: line as number,
            column: SourcePositionFrame.isWholeNumberFrom(column, 1) ? column as number : null,
            length: SourcePositionFrame.isWholeNumberFrom(length, 1) ? length as number : 1,
        };
    }

    /**
     * The line `line` of the file, counted from 1, or `null` when the
     * path is not a regular file, the file cannot be read, or it has
     * fewer lines. Anything but a regular file is refused before it is
     * read, since reading a device or a named pipe may never finish.
     */
    private static readCodeLine(file: string, line: number): string | null
    {
        let source: string;

        try
        {
            if (statSync(file).isFile() === false)
            {
                return null;
            }

            source = readFileSync(file, "utf-8");
        }
        catch
        {
            return null;
        }

        const sourceWithoutByteOrderMark = source.startsWith(SourcePositionFrame.BYTE_ORDER_MARK)
            ? source.slice(SourcePositionFrame.BYTE_ORDER_MARK.length)
            : source;

        return sourceWithoutByteOrderMark.split(SourcePositionFrame.LINE_TERMINATOR, line)[line - 1] ?? null;
    }

    /**
     * The line of code with its number in a gutter, and the marker line
     * under it. A column past the end of the line puts the marker just
     * after the line's last character.
     */
    private static drawCodeLine(line: number, column: number, codeLine: string, length: number): readonly string[]
    {
        const columnIndex = Math.min(column - 1, codeLine.length);
        const before = Array.from(codeLine.slice(0, columnIndex));
        const pointedAt = codeLine.slice(columnIndex, columnIndex + length);
        const after = Array.from(codeLine.slice(columnIndex + pointedAt.length));

        const isCutBefore = before.length > SourcePositionFrame.MAXIMUM_CONTEXT_CHARACTERS;
        const isCutAfter = after.length > SourcePositionFrame.MAXIMUM_CONTEXT_CHARACTERS;

        const shownBefore = (isCutBefore ? SourcePositionFrame.CUT_MARK : "") + SourcePositionFrame.draw(
            before.slice(before.length - Math.min(before.length, SourcePositionFrame.MAXIMUM_CONTEXT_CHARACTERS)).join("")
        );
        const shownPointedAt = SourcePositionFrame.draw(pointedAt);
        const shownAfter = SourcePositionFrame.draw(after.slice(0, SourcePositionFrame.MAXIMUM_CONTEXT_CHARACTERS).join(""))
            + (isCutAfter ? SourcePositionFrame.CUT_MARK : "");

        const lineNumber = String(line);
        const emptyGutter = " ".repeat(lineNumber.length);
        const markerIndent = " ".repeat(Bun.stringWidth(shownBefore));
        const marker = SourcePositionFrame.MARKER.repeat(Math.max(1, Bun.stringWidth(shownPointedAt)));

        return [
            `${lineNumber} | ${shownBefore}${shownPointedAt}${shownAfter}`,
            `${emptyGutter} | ${markerIndent}${marker}`,
        ];
    }

    /** A piece of the line as the terminal is given it: tabs as spaces, control characters removed. */
    private static draw(code: string): string
    {
        return ControlCharacterSanitiser.sanitise(code.replaceAll("\t", SourcePositionFrame.TAB_AS_SPACES));
    }

    private static isWholeNumberFrom(value: unknown, minimum: number): boolean
    {
        return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
    }
}
