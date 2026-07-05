import { describe, expect, test } from "bun:test";

import { BoxDrawingCharacters } from "@voltis/modules/Console/Io/BoxDrawingCharacters";
import { BoxRenderer } from "@voltis/modules/Console/Io/BoxRenderer";
import { StylePalette } from "@voltis/modules/Console/Io/StylePalette";
import { TextWidth } from "@voltis/modules/Console/Io/TextWidth";

/**
 * Frame geometry for the hand-rolled unicode box. The invariant every
 * case leans on: all rendered lines share one visual width, no matter
 * what the body contains — plain text, ANSI-styled text, emoji, or
 * wide CJK glyphs — because measurement happens before styling.
 */

function createPlainRenderer(): BoxRenderer
{
    return new BoxRenderer(new StylePalette(false));
}

function createStyledRenderer(): BoxRenderer
{
    return new BoxRenderer(new StylePalette(true));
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
            const rendered = createPlainRenderer().render(null, ["hi"]);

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
            const rendered = createPlainRenderer().render(null, ["hi"]);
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
            const rendered = createPlainRenderer().render(null, ["short", "the widest line here", "mid-size"]);

            expectUniformWidth(rendered);
            expect(linesOf(rendered)).toHaveLength(7);
        });

        test("an empty body still renders a well-formed box of top, padding rows, and bottom", () => {
            const rendered = createPlainRenderer().render(null, []);

            expect(linesOf(rendered)).toHaveLength(4);
            expectUniformWidth(rendered);
        });

        test("a title embeds into the top border between horizontal rules", () => {
            const rendered = createPlainRenderer().render("Voltis", ["hi"]);
            const topLine = linesOf(rendered)[0] as string;

            expect(topLine).toBe("╭─ Voltis ─╮");
            expectUniformWidth(rendered);
        });

        test("a title wider than the content drives the box width instead of overflowing it", () => {
            const rendered = createPlainRenderer().render("A Rather Long Box Title", ["hi"]);
            const topLine = linesOf(rendered)[0] as string;

            expect(topLine).toContain("A Rather Long Box Title");
            expectUniformWidth(rendered);
        });
    });

    describe("render — width-hazard content", () => {
        test("emoji content keeps every line the same visual width", () => {
            const rendered = createPlainRenderer().render(null, ["🙂 done", "plain"]);

            expectUniformWidth(rendered);
        });

        test("wide CJK content keeps every line the same visual width", () => {
            const rendered = createPlainRenderer().render(null, ["漢字漢字", "ab"]);

            expectUniformWidth(rendered);
        });

        test("user-supplied ANSI content aligns by visible width while raw lengths differ", () => {
            const styledLine = "\x1B[32mok\x1B[39m";
            const rendered = createPlainRenderer().render(null, [styledLine, "no"]);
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
            const rendered = createPlainRenderer().render(null, [
                { label: "Local", value: "http://127.0.0.1" },
                { label: "Env", value: "development" },
            ]);

            // Widest label "Local" (5) + 3 = an 8-column label cell.
            expect(rendered).toContain("Local   http://127.0.0.1");
            expect(rendered).toContain("Env     development");
            expectUniformWidth(rendered);
        });

        test("a wide-glyph label pads by visual width so the value column stays aligned", () => {
            const rendered = createPlainRenderer().render(null, [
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
            const rendered = createPlainRenderer().render("Server", [
                "Ready.",
                { label: "Local", value: "http://127.0.0.1" },
            ]);

            expectUniformWidth(rendered);
            expect(rendered).toContain("Ready.");
        });
    });

    describe("render — styled palette", () => {
        test("styling adds ANSI escapes without disturbing the visual alignment", () => {
            const rendered = createStyledRenderer().render("Voltis", [
                { label: "Local", value: "http://127.0.0.1" },
                "plain body line",
            ]);

            expect(rendered).toContain("\x1B[");
            expectUniformWidth(rendered);
        });
    });
});
