/**
 * Escapes the characters that let a logged string do more than show its
 * text.
 *
 * User-controlled values end up in every part of a log record: interpolated
 * into a message (`log().info(\`Login failed for ${email}\`)`), as a context
 * key or value, or inside an exception's message. Unescaped, such a value
 * can:
 *
 * - forge a separate log entry, with a line feed, a carriage return, or the
 *   line and paragraph separators (U+2028, U+2029), which some editors and
 *   log viewers treat as line breaks;
 * - drive a terminal that shows the log, with ESC and the other C0 and C1
 *   controls, or DEL: rewriting earlier lines, clearing the screen, or
 *   retitling the window;
 * - change the order in which a line is displayed, with the bidi embedding,
 *   override and isolate controls (U+202A to U+202E, U+2066 to U+2069), the
 *   Trojan Source set (CVE-2021-42574).
 *
 * Each of these characters is written as a visible escape, so the output
 * still shows what was logged. Tab is left as it is: it does not split a
 * line. So are the bidi marks LRM, RLM and ALM, which right-to-left text
 * uses and which reorder only neutral characters, and the joiners ZWJ and
 * ZWNJ, which emoji sequences and Persian and Indic text use. Every other
 * printable character passes through unchanged.
 *
 * `sanitise()` is for text output, such as the pretty formatter's.
 * `sanitiseJson()` is for the output of `JSON.stringify`, which escapes the
 * C0 controls itself but writes DEL, the C1 controls, the bidi controls and
 * the separators raw.
 *
 * Both built-in formatters escape every field they write with these
 * methods, so `AbstractTransport` passes their records through unchanged. A
 * formatter that declares `escapesUnsafeCharacters: false` has its record's
 * message passed through `sanitise()` by `AbstractTransport` first.
 */
export class LogMessageSanitiser
{
    /**
     * Every unsafe character: the C0 controls but tab, DEL, the C1 controls,
     * the line and paragraph separators, and the bidi embedding, override
     * and isolate controls.
     */
    private static readonly UNSAFE_CHARACTER_PATTERN = /[\x00-\x08\x0A-\x1F\x7F-\x9F\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

    /**
     * The unsafe characters `JSON.stringify` writes raw. It escapes every C0
     * control itself, so DEL is where this set begins.
     */
    private static readonly UNSAFE_CHARACTER_LEFT_BY_JSON_PATTERN = /[\x7F-\x9F\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

    /**
     * Escapes every unsafe character in text: a line feed as `\n`, a
     * carriage return as `\r`, any other control as `\xNN`, and the
     * separators and bidi controls as `\uNNNN`. Text with no unsafe
     * character is returned unchanged.
     */
    public static sanitise(text: string): string
    {
        return text.replace(
            LogMessageSanitiser.UNSAFE_CHARACTER_PATTERN,
            LogMessageSanitiser.escapeForText
        );
    }

    /**
     * Escapes every unsafe character that `JSON.stringify` wrote raw, as a
     * JSON `\uNNNN` escape. These characters are never part of the JSON
     * syntax around a string, and never part of an escape `JSON.stringify`
     * wrote, so the whole serialised value can be passed in and it parses
     * back to exactly the value that was serialised. JSON with no such
     * character is returned unchanged.
     */
    public static sanitiseJson(serialisedJson: string): string
    {
        return serialisedJson.replace(
            LogMessageSanitiser.UNSAFE_CHARACTER_LEFT_BY_JSON_PATTERN,
            LogMessageSanitiser.escapeForJson
        );
    }

    private static escapeForText(unsafeCharacter: string): string
    {
        const codePoint = unsafeCharacter.charCodeAt(0);

        if (codePoint === 0x0A)
        {
            return "\\n";
        }

        if (codePoint === 0x0D)
        {
            return "\\r";
        }

        if (codePoint <= 0xFF)
        {
            return `\\x${codePoint.toString(16).padStart(2, "0")}`;
        }

        return LogMessageSanitiser.writeUnicodeEscape(codePoint);
    }

    private static escapeForJson(unsafeCharacter: string): string
    {
        return LogMessageSanitiser.writeUnicodeEscape(unsafeCharacter.charCodeAt(0));
    }

    /** Writes a code point from the Basic Multilingual Plane as `\uNNNN`, in lowercase hex. */
    private static writeUnicodeEscape(codePoint: number): string
    {
        return `\\u${codePoint.toString(16).padStart(4, "0")}`;
    }
}
