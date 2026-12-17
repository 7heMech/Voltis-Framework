import { BoxDrawingCharacters } from "#voltis/modules/Console/Io/BoxDrawingCharacters";
import type { StylePalette } from "#voltis/modules/Console/Io/StylePalette";
import { TextWidth } from "#voltis/modules/Console/Io/TextWidth";
import type { BoxRow } from "#voltis/modules/Console/Io/Types/BoxRow";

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
 *
 * Given a maximum width, the box is kept within it: a line too long for
 * it is wrapped onto the rows below, and a value's rows start under the
 * value column. A line is never wrapped narrower than
 * {@link MINIMUM_WRAP_WIDTH}, so in a terminal too narrow for that the
 * box is wider than the terminal. A line that carries its own styling is
 * drawn whole, since a break could fall inside its escape codes.
 */
export class BoxRenderer
{
    public static readonly displayName: string = "BoxRenderer";

    private static readonly INNER_PADDING = 3;

    /** The columns between the widest label and the value column. */
    private static readonly LABEL_GAP = 3;

    /** The columns a box takes beyond its content: a border and the padding on each side. */
    private static readonly FRAME_WIDTH = 2 + BoxRenderer.INNER_PADDING * 2;

    /** The narrowest a line or a value is wrapped to, however narrow the box must be. */
    private static readonly MINIMUM_WRAP_WIDTH = 20;

    /** The character every escape code starts with, which marks a line that carries its own styling. */
    private static readonly ESCAPE_CHARACTER = "\x1B";

    private readonly palette: StylePalette;

    public constructor(palette: StylePalette)
    {
        this.palette = palette;
    }

    /**
     * The box, kept within `maximumWidth` columns, or drawn at its
     * content's width when it is `null`.
     */
    public render(title: string | null, lines: readonly BoxLine[], maximumWidth: number | null): string
    {
        const labelColumnWidth = this.widestLabelWidth(lines);
        const contentWidthLimit = maximumWidth === null ? null : maximumWidth - BoxRenderer.FRAME_WIDTH;
        const rows = lines.flatMap((line) => this.composeRows(line, labelColumnWidth, contentWidthLimit));
        const innerWidth = this.resolveInnerWidth(title, rows);

        const renderedRows: string[] = [];

        renderedRows.push(this.composeTopBorder(title, innerWidth));
        renderedRows.push(this.composeContentRow("", innerWidth));

        for (const row of rows)
        {
            renderedRows.push(this.composeContentRow(row.styled, innerWidth, TextWidth.of(row.plain)));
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

    /**
     * The rows one line is drawn as: one, or more when it is wrapped to
     * `contentWidthLimit`. A value's first row carries its label, and the
     * rows after it start under the value column.
     */
    private composeRows(line: BoxLine, labelColumnWidth: number, contentWidthLimit: number | null): BoxRow[]
    {
        if (typeof line === "string")
        {
            return this.wrapToLimit(line, contentWidthLimit).map((piece) =>
            {
                return { plain: piece, styled: piece };
            });
        }

        const labelCell = TextWidth.padEnd(line.label, labelColumnWidth + BoxRenderer.LABEL_GAP);
        const continuationCell = " ".repeat(TextWidth.of(labelCell));
        const valueWidthLimit = contentWidthLimit === null ? null : contentWidthLimit - TextWidth.of(labelCell);

        return this.wrapToLimit(line.value, valueWidthLimit).map((piece, pieceIndex) =>
        {
            const isFirstRow = pieceIndex === 0;
            const leadingCell = isFirstRow ? labelCell : continuationCell;
            const styledLeadingCell = isFirstRow ? this.palette.muted(labelCell) : continuationCell;

            return { plain: `${leadingCell}${piece}`, styled: `${styledLeadingCell}${this.palette.bold(piece)}` };
        });
    }

    /**
     * `text` wrapped to `widthLimit`, but never narrower than
     * {@link MINIMUM_WRAP_WIDTH}. Text is left whole when there is no
     * limit, or when it carries its own styling.
     */
    private wrapToLimit(text: string, widthLimit: number | null): string[]
    {
        if (widthLimit === null || text.includes(BoxRenderer.ESCAPE_CHARACTER))
        {
            return [text];
        }

        return TextWidth.wrap(text, Math.max(widthLimit, BoxRenderer.MINIMUM_WRAP_WIDTH));
    }

    private resolveInnerWidth(title: string | null, rows: readonly BoxRow[]): number
    {
        let widestContent = 0;

        for (const row of rows)
        {
            widestContent = Math.max(widestContent, TextWidth.of(row.plain));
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
