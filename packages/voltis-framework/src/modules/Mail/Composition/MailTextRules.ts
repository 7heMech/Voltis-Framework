/**
 * What the Mail module does to text before it becomes part of an email,
 * in one place so every field follows the same rules.
 *
 * A control character here is any character of Unicode's `Cc` category:
 * the C0 controls, DEL and the C1 controls. A line break is a carriage
 * return or a line feed, which are controls, and the line and paragraph
 * separators (U+2028 and U+2029), which are not.
 */
export class MailTextRules
{
    public static readonly displayName: string = "MailTextRules";

    private static readonly CONTROL_OR_LINE_BREAK_RUN: RegExp = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;

    private static readonly CONTROL_OR_LINE_BREAK: RegExp = /[\p{Cc}\p{Zl}\p{Zp}]/u;

    /**
     * Text made safe for a header that people read, a subject or a
     * display name: each run of control characters and line breaks
     * becomes one space, and the ends are trimmed.
     *
     * A line break in a header is how a value adds a header of its own,
     * so none may stay. Replacing it keeps the words, where refusing it
     * would fail a mail over a stray line break in somebody's name. The
     * mail server's library does the same when it writes a header, so the
     * value recorded here is the value sent.
     */
    public static normaliseHeaderText(headerText: string): string
    {
        return headerText.replace(MailTextRules.CONTROL_OR_LINE_BREAK_RUN, " ").trim();
    }

    /**
     * Text made fit to repeat in an error's message, an event or a log
     * line: on one line, as `normaliseHeaderText()` makes it, and no
     * longer than `maximumLength` UTF-16 code units. The cut never lands
     * between the two code units of one character, such as an emoji, so
     * what is left can always be encoded as UTF-8.
     */
    public static excerptForMessage(text: string, maximumLength: number): string
    {
        const excerpt = MailTextRules.normaliseHeaderText(text).slice(0, maximumLength);
        const lastCodeUnit = excerpt.charCodeAt(excerpt.length - 1);
        const endsWithHalfACharacter = lastCodeUnit >= 0xD800 && lastCodeUnit <= 0xDBFF;

        return endsWithHalfACharacter ? excerpt.slice(0, -1) : excerpt;
    }

    /** Whether text holds a control character or a line break anywhere. */
    public static holdsControlOrLineBreak(text: string): boolean
    {
        return MailTextRules.CONTROL_OR_LINE_BREAK.test(text);
    }

    /**
     * Whether text can be encoded as UTF-8 without being changed. A lone
     * surrogate cannot: an encoder writes U+FFFD in its place, so the
     * mail would carry other text than it was given.
     */
    public static isWellFormed(text: string): boolean
    {
        return text.isWellFormed();
    }
}
