/**
 * Strips terminal control characters from untrusted text before it is
 * echoed back to the terminal.
 *
 * Every C0 control (U+0000–U+001F), DEL (U+007F), and C1 control
 * (U+0080–U+009F) is removed. That defangs ANSI/CSI/OSC escape
 * sequences at their introducers — the bytes that let crafted input
 * recolour output, move the cursor, retitle the window, or spoof
 * additional lines — and covers the single-byte C1 forms (U+009B CSI,
 * U+009D OSC) as well as ESC-prefixed ones. A sequence remainder such
 * as `[31m` stays visible as plain text, so an echo still shows what
 * was actually passed.
 *
 * Printable Unicode passes through untouched — including RTL text and
 * bidi marks, which are legitimate in user data. Apply this to the
 * untrusted values a message interpolates (or to a whole single-line
 * message that embeds them), never inside the write verbs themselves:
 * verbs must preserve the palette's own styling and any styling a
 * caller applied deliberately.
 */
export class ControlCharacterSanitiser
{
    private static readonly controlCharacterPattern = /[\u0000-\u001F\u007F-\u009F]/g;

    public static sanitise(untrustedText: string): string
    {
        return untrustedText.replace(ControlCharacterSanitiser.controlCharacterPattern, "");
    }
}
