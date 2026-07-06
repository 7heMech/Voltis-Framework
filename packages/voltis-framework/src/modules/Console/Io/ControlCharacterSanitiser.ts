/**
 * Strips terminal control characters from untrusted text before it is
 * echoed back to the terminal.
 *
 * Every C0 control (U+0000-U+001F), DEL (U+007F), and C1 control
 * (U+0080-U+009F) is removed. That defangs ANSI/CSI/OSC escape
 * sequences at their introducers — the bytes that let crafted input
 * recolour output, move the cursor, retitle the window, or spoof
 * additional lines — and covers the single-byte C1 forms (U+009B CSI,
 * U+009D OSC) as well as ESC-prefixed ones. A sequence remainder such
 * as `[31m` stays visible as plain text, so an echo still shows what
 * was actually passed.
 *
 * Printable Unicode passes through untouched — including RTL text and
 * bidi marks, which are legitimate in user data. `sanitise` is the
 * inline-value form and removes every control character, newlines
 * included; `sanitiseMultiline` keeps newlines and tabs for block text
 * such as error messages and stack traces. Apply either to untrusted
 * text at the echo boundary, never inside the write verbs themselves:
 * verbs must preserve the palette's own styling and any styling a
 * caller applied deliberately.
 */
export class ControlCharacterSanitiser
{
    private static readonly controlCharacterPattern = /[\u0000-\u001F\u007F-\u009F]/g;

    /** Everything above except newline (U+000A) and tab (U+0009) — the genuine layout characters. */
    private static readonly nonLayoutControlCharacterPattern = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

    public static sanitise(untrustedText: string): string
    {
        return untrustedText.replace(ControlCharacterSanitiser.controlCharacterPattern, "");
    }

    /**
     * The layout-preserving variant for genuinely multi-line text -
     * error messages, stack traces, block guidance. Newlines and tabs
     * survive; every other control character is removed. Carriage
     * returns are stripped deliberately: a lone CR can overwrite the
     * current terminal line (a spoofing primitive), and stripping the
     * CR of a CRLF pair simply leaves the newline.
     */
    public static sanitiseMultiline(untrustedText: string): string
    {
        return untrustedText.replace(ControlCharacterSanitiser.nonLayoutControlCharacterPattern, "");
    }
}
