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

    /** Splits text into what a reader sees as one character each: an emoji sequence or a letter with its accents. */
    private static readonly CHARACTER_SEGMENTER: Intl.Segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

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

    /**
     * Splits `text` into lines no wider than `maximumWidth` columns,
     * breaking at spaces, with the spaces at each break dropped. A word
     * wider than the limit on its own, such as a long address, is broken
     * between two characters, never inside one, so an emoji sequence or a
     * letter with its accents stays whole. A single character wider than
     * the limit has a line to itself. Text that fits, the empty string
     * included, is its own one line.
     */
    public static wrap(text: string, maximumWidth: number): string[]
    {
        if (TextWidth.of(text) <= maximumWidth)
        {
            return [text];
        }

        const wrappedLines: string[] = [];
        let currentLine = "";

        for (const word of text.split(" "))
        {
            const candidate = currentLine === "" ? word : `${currentLine} ${word}`;

            if (TextWidth.of(candidate) <= maximumWidth)
            {
                currentLine = candidate;
                continue;
            }

            if (currentLine.trimEnd() !== "")
            {
                wrappedLines.push(currentLine.trimEnd());
            }

            const wordPieces = TextWidth.breakBetweenCharacters(word, maximumWidth);

            wrappedLines.push(...wordPieces.slice(0, -1));
            currentLine = wordPieces.at(-1) ?? "";
        }

        if (currentLine.trimEnd() !== "" || wrappedLines.length === 0)
        {
            wrappedLines.push(currentLine.trimEnd());
        }

        return wrappedLines;
    }

    /** `word` in pieces no wider than `maximumWidth`, each break between two characters. */
    private static breakBetweenCharacters(word: string, maximumWidth: number): string[]
    {
        const pieces: string[] = [];
        let currentPiece = "";

        for (const { segment: character } of TextWidth.CHARACTER_SEGMENTER.segment(word))
        {
            if (currentPiece !== "" && TextWidth.of(currentPiece + character) > maximumWidth)
            {
                pieces.push(currentPiece);
                currentPiece = "";
            }

            currentPiece += character;
        }

        pieces.push(currentPiece);

        return pieces;
    }
}
