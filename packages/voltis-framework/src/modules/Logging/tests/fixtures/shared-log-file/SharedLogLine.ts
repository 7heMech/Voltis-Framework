/**
 * The message each writer in the shared-log-file cases puts on a line, so
 * the test can rebuild exactly what every line should say and tell a line
 * that arrived whole from one that was torn, merged with another or
 * damaged. The padding mixes ASCII with characters UTF-8 writes as several
 * bytes (an emoji, a combining mark, a CJK character), so a line cut
 * between two writes would cut one of them.
 */
export class SharedLogLine
{
    private static readonly PADDING_PATTERN: readonly string[] = Array.from("abc \u{1F642} e\u0301 \u4E16 xyz ");

    /**
     * The message `writerId` writes as its line `lineNumber`, padded with
     * `paddingLength` code points.
     */
    public static messageOf(writerId: string, lineNumber: number, paddingLength: number): string
    {
        const padding: string[] = [];

        for (let position = 0; position < paddingLength; position++)
        {
            padding.push(SharedLogLine.PADDING_PATTERN[position % SharedLogLine.PADDING_PATTERN.length] ?? "");
        }

        return `writer ${writerId} line ${lineNumber} ${padding.join("")}`;
    }
}
