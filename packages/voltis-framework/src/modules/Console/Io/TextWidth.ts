/**
 * Terminal-column measurement helpers.
 *
 * `.length` counts UTF-16 code units — not terminal columns. Wide CJK
 * glyphs and emoji occupy two columns, combining marks occupy none,
 * and ANSI escapes occupy none at all. `Bun.stringWidth` handles all
 * of that natively (and ignores ANSI escapes by default), so every
 * box, table, and padded column in console output measures through
 * this class instead of `.length`.
 */
export class TextWidth
{
    public static readonly displayName: string = "TextWidth";

    public static of(text: string): number
    {
        return Bun.stringWidth(text);
    }

    public static padEnd(text: string, targetWidth: number): string
    {
        const currentWidth = TextWidth.of(text);

        if (currentWidth >= targetWidth)
        {
            return text;
        }

        return text + " ".repeat(targetWidth - currentWidth);
    }

    /**
     * Width-aware truncation with a `…` marker. Truncates by code
     * point so a surrogate pair is never split mid-character.
     */
    public static truncate(text: string, maximumWidth: number): string
    {
        if (TextWidth.of(text) <= maximumWidth)
        {
            return text;
        }

        const ellipsis = "…";
        const budget = maximumWidth - TextWidth.of(ellipsis);
        let truncated = "";
        let consumedWidth = 0;

        for (const codePoint of text)
        {
            const codePointWidth = TextWidth.of(codePoint);

            if (consumedWidth + codePointWidth > budget)
            {
                break;
            }

            truncated += codePoint;
            consumedWidth += codePointWidth;
        }

        return truncated + ellipsis;
    }
}
