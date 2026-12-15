/**
 * Removes terminal control characters from text that came from outside
 * the command before it is printed: a name or an option it was given, a
 * folder's path, a child command's output. A control character in such
 * text could recolour the output, move the cursor, retitle the window or
 * print lines that look like the command's own.
 *
 * Every C0 control (U+0000 to U+001F), DEL (U+007F) and C1 control
 * (U+0080 to U+009F) is removed. What follows an escape character, such
 * as `[31m`, stays as plain text, so the text still shows what was given.
 * `sanitise` is for a value within a line, and removes newlines too;
 * `sanitiseMultiline` keeps newlines and tabs, for a child's output.
 *
 * The command runs before anything is installed, so it cannot import the
 * framework's `ControlCharacterSanitiser`. This class removes exactly what
 * that one does, which a test holds it to.
 */
export class TerminalTextSanitiser
{
    private static readonly CONTROL_CHARACTER_PATTERN: RegExp = /[\u0000-\u001F\u007F-\u009F]/gu;

    private static readonly NON_LAYOUT_CONTROL_CHARACTER_PATTERN: RegExp = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/gu;

    public static sanitise(untrustedText: string): string
    {
        return untrustedText.replace(TerminalTextSanitiser.CONTROL_CHARACTER_PATTERN, "");
    }

    /** Keeps newlines and tabs. A carriage return is removed, since a lone one can write over the line before it. */
    public static sanitiseMultiline(untrustedText: string): string
    {
        return untrustedText.replace(TerminalTextSanitiser.NON_LAYOUT_CONTROL_CHARACTER_PATTERN, "");
    }
}
