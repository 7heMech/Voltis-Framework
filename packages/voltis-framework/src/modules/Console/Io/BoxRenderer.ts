import { BoxDrawingCharacters } from "#voltis/modules/Console/Io/BoxDrawingCharacters";
import type { StylePalette } from "#voltis/modules/Console/Io/StylePalette";
import { TextWidth } from "#voltis/modules/Console/Io/TextWidth";

/**
 * A box content line: a verbatim string, or a `{ label, value }` pair
 * rendered as a two-column row (labels padded to the widest label,
 * muted; values bold).
 */
export type BoxLine =
    | string
    | {
        readonly label: string;
        readonly value: string;
    };

/**
 * Hand-rolled rounded unicode box for startup banners and summaries:
 *
 * ```
 * ╭─ Voltis ─────────────────────╮
 * │                              │
 * │   Local   http://127.0.0.1   │
 * │                              │
 * ╰──────────────────────────────╯
 * ```
 *
 * All measurement goes through `TextWidth`, so user-supplied values
 * containing wide glyphs or emoji keep the frame aligned. Styling is
 * applied after measurement — escapes never distort the width maths.
 */
export class BoxRenderer
{
    public static readonly displayName: string = "BoxRenderer";

    private static readonly INNER_PADDING = 3;

    private readonly palette: StylePalette;

    public constructor(palette: StylePalette)
    {
        this.palette = palette;
    }

    public render(title: string | null, lines: readonly BoxLine[]): string
    {
        const labelColumnWidth = this.widestLabelWidth(lines);
        const plainRows = lines.map((line) => this.composePlainRow(line, labelColumnWidth));
        const innerWidth = this.resolveInnerWidth(title, plainRows);

        const renderedRows: string[] = [];

        renderedRows.push(this.composeTopBorder(title, innerWidth));
        renderedRows.push(this.composeContentRow("", innerWidth));

        for (let rowIndex = 0; rowIndex < plainRows.length; rowIndex += 1)
        {
            const plainRow = plainRows[rowIndex] as string;
            const styledRow = this.composeStyledRow(lines[rowIndex] as BoxLine, labelColumnWidth);

            renderedRows.push(this.composeContentRow(styledRow, innerWidth, TextWidth.of(plainRow)));
        }

        renderedRows.push(this.composeContentRow("", innerWidth));
        renderedRows.push(this.composeBottomBorder(innerWidth));

        return renderedRows.join("\n");
    }

    private widestLabelWidth(lines: readonly BoxLine[]): number
    {
        let widest = 0;

        for (const line of lines)
        {
            if (typeof line === "string")
            {
                continue;
            }

            widest = Math.max(widest, TextWidth.of(line.label));
        }

        return widest;
    }

    private composePlainRow(line: BoxLine, labelColumnWidth: number): string
    {
        if (typeof line === "string")
        {
            return line;
        }

        return `${TextWidth.padEnd(line.label, labelColumnWidth + 3)}${line.value}`;
    }

    private composeStyledRow(line: BoxLine, labelColumnWidth: number): string
    {
        if (typeof line === "string")
        {
            return line;
        }

        return `${this.palette.muted(TextWidth.padEnd(line.label, labelColumnWidth + 3))}${this.palette.bold(line.value)}`;
    }

    private resolveInnerWidth(title: string | null, plainRows: readonly string[]): number
    {
        let widestContent = 0;

        for (const plainRow of plainRows)
        {
            widestContent = Math.max(widestContent, TextWidth.of(plainRow));
        }

        const contentWidth = widestContent + BoxRenderer.INNER_PADDING * 2;
        const titleWidth = title === null ? 0 : TextWidth.of(title) + 4;

        return Math.max(contentWidth, titleWidth);
    }

    private composeTopBorder(title: string | null, innerWidth: number): string
    {
        if (title === null)
        {
            return `${BoxDrawingCharacters.TopLeft}${BoxDrawingCharacters.Horizontal.repeat(innerWidth)}${BoxDrawingCharacters.TopRight}`;
        }

        const titleSegment = `${BoxDrawingCharacters.Horizontal} ${this.palette.brand(title)} `;
        const titleSegmentWidth = 2 + TextWidth.of(title) + 1;
        const remaining = Math.max(0, innerWidth - titleSegmentWidth);

        return `${BoxDrawingCharacters.TopLeft}${titleSegment}${BoxDrawingCharacters.Horizontal.repeat(remaining)}${BoxDrawingCharacters.TopRight}`;
    }

    private composeBottomBorder(innerWidth: number): string
    {
        return `${BoxDrawingCharacters.BottomLeft}${BoxDrawingCharacters.Horizontal.repeat(innerWidth)}${BoxDrawingCharacters.BottomRight}`;
    }

    private composeContentRow(styledContent: string, innerWidth: number, plainContentWidth?: number): string
    {
        const contentWidth = plainContentWidth ?? TextWidth.of(styledContent);
        const leftPadding = " ".repeat(BoxRenderer.INNER_PADDING);
        const rightPadding = " ".repeat(Math.max(0, innerWidth - BoxRenderer.INNER_PADDING - contentWidth));

        return `${BoxDrawingCharacters.Vertical}${leftPadding}${styledContent}${rightPadding}${BoxDrawingCharacters.Vertical}`;
    }
}
