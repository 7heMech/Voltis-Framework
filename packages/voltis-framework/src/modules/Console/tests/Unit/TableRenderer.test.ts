import { describe, expect, test } from "bun:test";

import { BoxDrawingCharacters } from "#voltis/modules/Console/Io/BoxDrawingCharacters";
import { StylePalette } from "#voltis/modules/Console/Io/StylePalette";
import { TableRenderer } from "#voltis/modules/Console/Io/TableRenderer";
import { TextWidth } from "#voltis/modules/Console/Io/TextWidth";

/**
 * The hand-rolled table renderer. Column widths must come from the
 * widest cell measured in terminal columns (not code units), and the
 * frame must share its glyph set with `BoxRenderer` so composed
 * console output never mixes styles.
 */

function createPlainRenderer(): TableRenderer
{
    return new TableRenderer(new StylePalette(false));
}

function createStyledRenderer(): TableRenderer
{
    return new TableRenderer(new StylePalette(true));
}

function linesOf(rendered: string): readonly string[]
{
    return rendered.split("\n");
}

function expectUniformWidth(rendered: string): void
{
    const widths = linesOf(rendered).map((line) => TextWidth.of(line));
    const firstWidth = widths[0];

    for (const width of widths)
    {
        expect(width).toBe(firstWidth as number);
    }
}

describe("TableRenderer", () => {
    describe("render — framed mode (the default)", () => {
        test("a one-cell table renders the exact framed shape", () => {
            const rendered = createPlainRenderer().render(["A"], [["b"]]);

            expect(linesOf(rendered)).toEqual([
                "╭───╮",
                "│ A │",
                "├───┤",
                "│ b │",
                "╰───╯",
            ]);
        });

        test("the frame uses the shared box-drawing glyph set at every junction", () => {
            const rendered = createPlainRenderer().render(["A", "B"], [["1", "2"]]);
            const lines = linesOf(rendered);
            const topLine = lines[0] as string;
            const separatorLine = lines[2] as string;
            const bottomLine = lines[lines.length - 1] as string;

            expect(topLine.startsWith(BoxDrawingCharacters.TopLeft)).toBe(true);
            expect(topLine).toContain(BoxDrawingCharacters.TeeDown);
            expect(topLine.endsWith(BoxDrawingCharacters.TopRight)).toBe(true);
            expect(separatorLine.startsWith(BoxDrawingCharacters.TeeRight)).toBe(true);
            expect(separatorLine).toContain(BoxDrawingCharacters.Cross);
            expect(separatorLine.endsWith(BoxDrawingCharacters.TeeLeft)).toBe(true);
            expect(bottomLine.startsWith(BoxDrawingCharacters.BottomLeft)).toBe(true);
            expect(bottomLine).toContain(BoxDrawingCharacters.TeeUp);
            expect(bottomLine.endsWith(BoxDrawingCharacters.BottomRight)).toBe(true);
        });

        test("each column sizes to its widest cell, whether that is a header or a row value", () => {
            const rendered = createPlainRenderer().render(
                ["Name", "Role"],
                [
                    ["Ada", "Engineer"],
                    ["Bo", "PM"],
                ]
            );

            // "Engineer" (8) beats the header "Role" (4); "Name" (4) beats
            // both row values in the first column.
            expect(rendered).toContain("│ Name │ Role     │");
            expect(rendered).toContain("│ Ada  │ Engineer │");
            expect(rendered).toContain("│ Bo   │ PM       │");
            expectUniformWidth(rendered);
        });

        test("wide CJK cells size their column by terminal columns, keeping the frame aligned", () => {
            const rendered = createPlainRenderer().render(["h"], [["漢字漢字"]]);

            // "漢字漢字" is 8 columns wide, so the single-column frame pads
            // the one-character header out to 8.
            expect(rendered).toContain("│ h        │");
            expect(rendered).toContain("│ 漢字漢字 │");
            expectUniformWidth(rendered);
        });

        test("ANSI-styled cell content aligns by visible width while raw lengths differ", () => {
            const styledCell = "\x1B[31mred\x1B[39m";
            const rendered = createPlainRenderer().render(
                ["Colour"],
                [
                    [styledCell],
                    ["green"],
                ]
            );
            const lines = linesOf(rendered);
            const styledRow = lines[3] as string;
            const plainRow = lines[4] as string;

            expectUniformWidth(rendered);
            expect(styledRow).toContain("\x1B[31m");
            expect(styledRow.length).not.toBe(plainRow.length);
        });

        test("a single-row table renders header, separator, and the one row", () => {
            const rendered = createPlainRenderer().render(["Key"], [["value"]]);

            expect(linesOf(rendered)).toHaveLength(5);
            expectUniformWidth(rendered);
        });

        test("a short row pads its missing cells with blanks", () => {
            const rendered = createPlainRenderer().render(
                ["A", "B"],
                [
                    ["1", "2"],
                    ["only"],
                ]
            );

            expect(rendered).toContain("│ only │   │");
            expectUniformWidth(rendered);
        });

        test("a row longer than the header extends the table with a blank-headed column", () => {
            const rendered = createPlainRenderer().render(
                ["A"],
                [["1", "extra"]]
            );

            expect(rendered).toContain("│ A │       │");
            expect(rendered).toContain("│ 1 │ extra │");
            expectUniformWidth(rendered);
        });

        test("headers-only input renders the frame and header with no body rows", () => {
            const rendered = createPlainRenderer().render(["A", "B"], []);

            expect(linesOf(rendered)).toEqual([
                "╭───┬───╮",
                "│ A │ B │",
                "├───┼───┤",
                "╰───┴───╯",
            ]);
        });

        test("a fully empty table degenerates to a zero-column frame without crashing", () => {
            const rendered = createPlainRenderer().render([], []);

            // Degenerate but stable: corners and edges collapse together.
            expect(linesOf(rendered)).toEqual([
                "╭╮",
                "││",
                "├┤",
                "╰╯",
            ]);
        });
    });

    describe("render — borderless mode", () => {
        test("renders padded columns with a two-space gap and no frame glyphs", () => {
            const rendered = createPlainRenderer().render(
                ["Name", "Role"],
                [
                    ["Ada", "Engineer"],
                    ["Bo", "PM"],
                ],
                { borders: false }
            );

            expect(linesOf(rendered)).toEqual([
                "Name  Role    ",
                "Ada   Engineer",
                "Bo    PM      ",
            ]);
            expect(rendered).not.toContain(BoxDrawingCharacters.Vertical);
            expect(rendered).not.toContain(BoxDrawingCharacters.Horizontal);
        });

        test("borderless columns still size by visual width for wide glyphs", () => {
            const rendered = createPlainRenderer().render(
                ["h", "x"],
                [["漢字", "y"]],
                { borders: false }
            );

            expect(linesOf(rendered)).toEqual([
                "h     x",
                "漢字  y",
            ]);
        });
    });

    describe("render — styled palette", () => {
        test("styling adds ANSI escapes without disturbing the frame alignment", () => {
            const rendered = createStyledRenderer().render(
                ["Name"],
                [["Ada"]]
            );

            expect(rendered).toContain("\x1B[");
            expectUniformWidth(rendered);
        });
    });
});
