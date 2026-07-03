import { BoxDrawingCharacters } from "@voltis/modules/Console/Io/BoxDrawingCharacters";
import type { StylePalette } from "@voltis/modules/Console/Io/StylePalette";
import { TextWidth } from "@voltis/modules/Console/Io/TextWidth";

export type TableRenderOptions = {
    /** `true` (default) draws a full unicode frame; `false` renders padded columns only. */
    readonly borders?: boolean;
};

/**
 * Hand-rolled table renderer — Voltis deliberately ships no
 * third-party table dependency. Column widths measure through
 * `TextWidth` (ANSI- and wide-glyph-aware via `Bun.stringWidth`), and
 * the frame shares its glyph set with `BoxRenderer`, so composed
 * output can never disagree about width or style.
 */
export class TableRenderer
{
    public static readonly displayName: string = "TableRenderer";

    private static readonly CELL_PADDING = 1;
    private static readonly BORDERLESS_COLUMN_GAP = 2;

    private readonly palette: StylePalette;

    public constructor(palette: StylePalette)
    {
        this.palette = palette;
    }

    public render(
        headers: readonly string[],
        rows: readonly (readonly string[])[],
        options?: TableRenderOptions
    ): string
    {
        const columnWidths = this.resolveColumnWidths(headers, rows);

        if (options?.borders === false)
        {
            return this.renderBorderless(headers, rows, columnWidths);
        }

        return this.renderFramed(headers, rows, columnWidths);
    }

    private resolveColumnWidths(headers: readonly string[], rows: readonly (readonly string[])[]): readonly number[]
    {
        const columnCount = Math.max(headers.length, ...rows.map((row) => row.length), 0);
        const widths: number[] = new Array<number>(columnCount).fill(0);

        for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1)
        {
            widths[columnIndex] = TextWidth.of(headers[columnIndex] ?? "");

            for (const row of rows)
            {
                widths[columnIndex] = Math.max(
                    widths[columnIndex] as number,
                    TextWidth.of(row[columnIndex] ?? "")
                );
            }
        }

        return widths;
    }

    private renderBorderless(
        headers: readonly string[],
        rows: readonly (readonly string[])[],
        columnWidths: readonly number[]
    ): string
    {
        const gap = " ".repeat(TableRenderer.BORDERLESS_COLUMN_GAP);
        const renderedLines: string[] = [];

        renderedLines.push(
            columnWidths
                .map((width, columnIndex) => this.palette.bold(TextWidth.padEnd(headers[columnIndex] ?? "", width)))
                .join(gap)
        );

        for (const row of rows)
        {
            renderedLines.push(
                columnWidths
                    .map((width, columnIndex) => TextWidth.padEnd(row[columnIndex] ?? "", width))
                    .join(gap)
            );
        }

        return renderedLines.join("\n");
    }

    private renderFramed(
        headers: readonly string[],
        rows: readonly (readonly string[])[],
        columnWidths: readonly number[]
    ): string
    {
        const renderedLines: string[] = [];

        renderedLines.push(this.composeFrameLine(
            columnWidths,
            BoxDrawingCharacters.TopLeft,
            BoxDrawingCharacters.TeeDown,
            BoxDrawingCharacters.TopRight
        ));

        renderedLines.push(this.composeContentLine(
            headers,
            columnWidths,
            (text) => this.palette.bold(text)
        ));

        renderedLines.push(this.composeFrameLine(
            columnWidths,
            BoxDrawingCharacters.TeeRight,
            BoxDrawingCharacters.Cross,
            BoxDrawingCharacters.TeeLeft
        ));

        for (const row of rows)
        {
            renderedLines.push(this.composeContentLine(row, columnWidths, (text) => text));
        }

        renderedLines.push(this.composeFrameLine(
            columnWidths,
            BoxDrawingCharacters.BottomLeft,
            BoxDrawingCharacters.TeeUp,
            BoxDrawingCharacters.BottomRight
        ));

        return renderedLines.join("\n");
    }

    private composeFrameLine(
        columnWidths: readonly number[],
        leftGlyph: string,
        junctionGlyph: string,
        rightGlyph: string
    ): string
    {
        const segments = columnWidths.map((width) =>
            BoxDrawingCharacters.Horizontal.repeat(width + TableRenderer.CELL_PADDING * 2)
        );

        return `${leftGlyph}${segments.join(junctionGlyph)}${rightGlyph}`;
    }

    private composeContentLine(
        cells: readonly string[],
        columnWidths: readonly number[],
        styleCell: (text: string) => string
    ): string
    {
        const padding = " ".repeat(TableRenderer.CELL_PADDING);

        const segments = columnWidths.map((width, columnIndex) => {
            const paddedCell = TextWidth.padEnd(cells[columnIndex] ?? "", width);
            return `${padding}${styleCell(paddedCell)}${padding}`;
        });

        return `${BoxDrawingCharacters.Vertical}${segments.join(BoxDrawingCharacters.Vertical)}${BoxDrawingCharacters.Vertical}`;
    }
}
