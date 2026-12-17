import { describe, expect, test } from "bun:test";

import { BoxDrawingCharacters } from "#voltis/modules/Console/Io/BoxDrawingCharacters";
import { BoxRenderer } from "#voltis/modules/Console/Io/BoxRenderer";
import type { BoxLine } from "#voltis/modules/Console/Io/BoxRenderer";
import { StylePalette } from "#voltis/modules/Console/Io/StylePalette";
import { TextWidth } from "#voltis/modules/Console/Io/TextWidth";

/**
 * Frame geometry for the hand-rolled unicode box. The invariant every
 * case leans on: all rendered lines share one visual width, no matter
 * what the body contains — plain text, ANSI-styled text, emoji, or
 * wide CJK glyphs — because measurement happens before styling.
 * Given a maximum width, as a terminal's, the box keeps within it by
 * wrapping long lines, so a long value such as a database error never
 * pushes the right border past the terminal's edge.
 */

const ESCAPE = "\x1B";
const DATABASE_ERROR =
    "primary — unreachable — continuing (bootCheck: warn): Could not establish a database connection to " +
    "postgres://voltis@localhost:5432/voltis_dev — SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string.";

function createPlainRenderer(): BoxRenderer
{
    return new BoxRenderer(new StylePalette(false));
}

function createStyledRenderer(): BoxRenderer
{
    return new BoxRenderer(new StylePalette(true));
}

/** A box with no maximum width, as for output that is not a terminal. */
function renderPlain(title: string | null, lines: readonly BoxLine[]): string
{
    return createPlainRenderer().render(title, lines, null);
}

function renderStyled(title: string | null, lines: readonly BoxLine[]): string
{
    return createStyledRenderer().render(title, lines, null);
}

function linesOf(rendered: string): readonly string[]
{
    return rendered.split("\n");
}

function visualWidthsOf(rendered: string): readonly number[]
{
    return linesOf(rendered).map((line) => TextWidth.of(line));
}

function expectUniformWidth(rendered: string): void
{
    const widths = visualWidthsOf(rendered);
    const firstWidth = widths[0];

    for (const width of widths)
    {
        expect(width).toBe(firstWidth as number);
    }
}

describe("BoxRenderer", () => {
    describe("render — frame geometry", () => {
        test("a single-line untitled box renders the exact five-row rounded frame", () => {
            const rendered = renderPlain(null, ["hi"]);

            // Inner width = content (2) + 3-column padding each side = 8.
            expect(linesOf(rendered)).toEqual([
                "╭────────╮",
                "│        │",
                "│   hi   │",
                "│        │",
                "╰────────╯",
            ]);
        });

        test("the frame glyphs come from the shared BoxDrawingCharacters set", () => {
            const rendered = renderPlain(null, ["hi"]);
            const lines = linesOf(rendered);
            const topLine = lines[0] as string;
            const contentLine = lines[2] as string;
            const bottomLine = lines[lines.length - 1] as string;

            expect(topLine.startsWith(BoxDrawingCharacters.TopLeft)).toBe(true);
            expect(topLine.endsWith(BoxDrawingCharacters.TopRight)).toBe(true);
            expect(topLine).toContain(BoxDrawingCharacters.Horizontal);
            expect(contentLine.startsWith(BoxDrawingCharacters.Vertical)).toBe(true);
            expect(contentLine.endsWith(BoxDrawingCharacters.Vertical)).toBe(true);
            expect(bottomLine.startsWith(BoxDrawingCharacters.BottomLeft)).toBe(true);
            expect(bottomLine.endsWith(BoxDrawingCharacters.BottomRight)).toBe(true);
        });

        test("a multi-line body aligns every row to the widest line", () => {
            const rendered = renderPlain(null, ["short", "the widest line here", "mid-size"]);

            expectUniformWidth(rendered);
            expect(linesOf(rendered)).toHaveLength(7);
        });

        test("an empty body still renders a well-formed box of top, padding rows, and bottom", () => {
            const rendered = renderPlain(null, []);

            expect(linesOf(rendered)).toHaveLength(4);
            expectUniformWidth(rendered);
        });

        test("a title embeds into the top border between horizontal rules", () => {
            const rendered = renderPlain("Voltis", ["hi"]);
            const topLine = linesOf(rendered)[0] as string;

            expect(topLine).toBe("╭─ Voltis ─╮");
            expectUniformWidth(rendered);
        });

        test("a title wider than the content drives the box width instead of overflowing it", () => {
            const rendered = renderPlain("A Rather Long Box Title", ["hi"]);
            const topLine = linesOf(rendered)[0] as string;

            expect(topLine).toContain("A Rather Long Box Title");
            expectUniformWidth(rendered);
        });
    });

    describe("render — width-hazard content", () => {
        test("emoji content keeps every line the same visual width", () => {
            const rendered = renderPlain(null, ["🙂 done", "plain"]);

            expectUniformWidth(rendered);
        });

        test("wide CJK content keeps every line the same visual width", () => {
            const rendered = renderPlain(null, ["漢字漢字", "ab"]);

            expectUniformWidth(rendered);
        });

        test("user-supplied ANSI content aligns by visible width while raw lengths differ", () => {
            const styledLine = "\x1B[32mok\x1B[39m";
            const rendered = renderPlain(null, [styledLine, "no"]);
            const lines = linesOf(rendered);
            const styledRow = lines[2] as string;
            const plainRow = lines[3] as string;

            expectUniformWidth(rendered);

            // The escape codes are physically present, so code-unit lengths
            // disagree even though the columns line up.
            expect(styledRow).toContain("\x1B[32m");
            expect(styledRow.length).not.toBe(plainRow.length);
        });
    });

    describe("render — label/value rows", () => {
        test("labels pad to the widest label plus a three-column gutter before the value", () => {
            const rendered = renderPlain(null, [
                { label: "Local", value: "http://127.0.0.1" },
                { label: "Env", value: "development" },
            ]);

            // Widest label "Local" (5) + 3 = an 8-column label cell.
            expect(rendered).toContain("Local   http://127.0.0.1");
            expect(rendered).toContain("Env     development");
            expectUniformWidth(rendered);
        });

        test("a wide-glyph label pads by visual width so the value column stays aligned", () => {
            const rendered = renderPlain(null, [
                { label: "漢字", value: "wide" },
                { label: "en", value: "narrow" },
            ]);

            // Both labels occupy 4 columns, so both value cells start after
            // the same 7-column (4 + 3) gutter.
            expect(rendered).toContain("漢字   wide");
            expect(rendered).toContain("en     narrow");
            expectUniformWidth(rendered);
        });

        test("string lines and label/value lines mix in a single aligned box", () => {
            const rendered = renderPlain("Server", [
                "Ready.",
                { label: "Local", value: "http://127.0.0.1" },
            ]);

            expectUniformWidth(rendered);
            expect(rendered).toContain("Ready.");
        });
    });

    describe("render — styled palette", () => {
        test("styling adds ANSI escapes without disturbing the visual alignment", () => {
            const rendered = renderStyled("Voltis", [
                { label: "Local", value: "http://127.0.0.1" },
                "plain body line",
            ]);

            expect(rendered).toContain("\x1B[");
            expectUniformWidth(rendered);
        });
    });

    describe("render — kept within a maximum width", () => {
        test("a value too long for the width wraps onto rows that start under the value column", () => {
            const rendered = createPlainRenderer().render(null, [{ label: "Db", value: "one two three four five six seven" }], 40);

            expect(linesOf(rendered)).toEqual([
                "╭──────────────────────────────────────╮",
                "│                                      │",
                "│   Db   one two three four five six   │",
                "│        seven                         │",
                "│                                      │",
                "╰──────────────────────────────────────╯",
            ]);
        });

        test("the start-up box with a database error keeps every line within a 60-column terminal", () => {
            const rendered = createPlainRenderer().render("Voltis", [
                { label: "Local", value: "http://127.0.0.1/" },
                { label: "Database", value: DATABASE_ERROR },
                "",
                "Press Ctrl+C to stop",
            ], 60);

            expectUniformWidth(rendered);
            expect(visualWidthsOf(rendered)[0]).toBe(60);
            expect(rendered).toContain("│   Database   primary — unreachable — continuing ");
            expect(rendered).toContain("│              (bootCheck: warn): Could not establish a ");
            expect(rendered).toContain("│   Press Ctrl+C to stop ");
        });

        test("every word of a wrapped value is kept, in order", () => {
            const rendered = createPlainRenderer().render(null, [{ label: "Database", value: DATABASE_ERROR }], 50);
            const valueText = linesOf(rendered)
                .slice(2, -2)
                .map((row) => row.slice(1, -1).trim().replace(/^Database\s+/u, ""))
                .join(" ");

            expect(valueText.replaceAll(" ", "")).toBe(DATABASE_ERROR.replaceAll(" ", ""));
        });

        test("a string line too long for the width wraps at the content's width: the width less the borders and padding", () => {
            const rendered = createPlainRenderer().render(null, ["alpha beta gamma delta epsilon zeta eta theta"], 30);

            // 30 columns, less a border and three columns of padding on each side, leaves 22 for the text.
            expectUniformWidth(rendered);
            expect(visualWidthsOf(rendered)[0]).toBe(30);
            expect(linesOf(rendered).slice(2, -2).map((row) => row.slice(1, -1).trim())).toEqual([
                "alpha beta gamma delta",
                "epsilon zeta eta theta",
            ]);
        });

        test("a word longer than the width, such as an address, is broken between characters to fit", () => {
            const address = "postgres://voltis@localhost:5432/voltis_development_database";
            const rendered = createPlainRenderer().render(null, [{ label: "Url", value: address }], 40);
            const valueRows = linesOf(rendered).slice(2, -2).map((row) => row.slice(1, -1).trim().replace(/^Url\s+/u, ""));

            expectUniformWidth(rendered);
            expect(visualWidthsOf(rendered)[0]).toBe(40);
            expect(valueRows.join("")).toBe(address);
        });

        test("with no maximum width, as for output that is not a terminal, a long value stays on one row", () => {
            const rendered = renderPlain(null, [{ label: "Database", value: DATABASE_ERROR }]);

            expect(linesOf(rendered)).toHaveLength(5);
            expect(rendered).toContain(DATABASE_ERROR);
        });

        test("a line is never wrapped narrower than twenty columns, so a very narrow terminal gets a box wider than itself", () => {
            const rendered = createPlainRenderer().render(null, ["a".repeat(30)], 10);

            expectUniformWidth(rendered);
            expect(linesOf(rendered).slice(2, -2).map((row) => row.slice(1, -1).trim())).toEqual(["a".repeat(20), "a".repeat(10)]);
        });

        test("a value is never wrapped narrower than twenty columns either, however wide its label column", () => {
            const rendered = createPlainRenderer().render(null, [{ label: "A rather long label", value: "b".repeat(30) }], 30);

            expectUniformWidth(rendered);
            expect(rendered).toContain(`A rather long label   ${"b".repeat(20)}`);
            expect(rendered).toContain(`${" ".repeat(22)}${"b".repeat(10)}`);
        });

        test("a line that carries its own styling is drawn whole past the width, since a break could split its escape codes", () => {
            const styledLine = `${ESCAPE}[32m${"x".repeat(50)}${ESCAPE}[39m`;
            const rendered = createPlainRenderer().render(null, [styledLine, { label: "Note", value: `${ESCAPE}[1m${"y".repeat(50)}${ESCAPE}[22m` }], 40);

            expect(linesOf(rendered)).toHaveLength(6);
            expect(rendered).toContain(styledLine);
            expectUniformWidth(rendered);
        });

        test("an empty spacer line stays one empty row", () => {
            const rendered = createPlainRenderer().render(null, ["above", "", "below"], 40);

            expect(linesOf(rendered).slice(2, -2).map((row) => row.slice(1, -1).trim())).toEqual(["above", "", "below"]);
        });

        test("a title longer than the width still sets the box's width, as it does with no maximum", () => {
            const rendered = createPlainRenderer().render("A Rather Long Box Title Indeed", ["hi"], 20);

            expect(linesOf(rendered)[0]).toContain("A Rather Long Box Title Indeed");
            expectUniformWidth(rendered);
        });

        test("styled, each wrapped piece of a value is bold, the label is styled on its first row only, and the frame stays aligned", () => {
            const rendered = createStyledRenderer().render(null, [{ label: "Db", value: "one two three four five six seven" }], 40);
            const rows = linesOf(rendered);
            const firstValueRow = rows[2] as string;
            const continuationRow = rows[3] as string;

            expectUniformWidth(rendered);
            expect(visualWidthsOf(rendered)[0]).toBe(40);
            expect(firstValueRow).toContain(`${ESCAPE}[90mDb   ${ESCAPE}[39m`);
            expect(firstValueRow).toContain(`${ESCAPE}[1mone two three four five six${ESCAPE}[22m`);
            expect(continuationRow).toContain(`│        ${ESCAPE}[1mseven${ESCAPE}[22m`);
            expect(continuationRow).not.toContain(`${ESCAPE}[90m`);
        });
    });
});
