/**
 * Defends text-based log output against log injection attacks.
 *
 * User-controlled values frequently end up interpolated into `LogRecord.message`
 * (e.g. `log().info(\`Login failed for ${email}\`)`). Without sanitisation, an
 * attacker can submit input containing `\r\n` followed by a forged log line and
 * have it appear as a separate, attacker-controlled entry in the log file —
 * confusing log parsers, audit trails, and humans tailing the file. ANSI escape
 * sequences pose a related threat: they can rewrite previously printed lines or
 * smuggle hidden text in a terminal session.
 *
 * Every C0 control character (0x00–0x1F) except tab, the DEL control (0x7F),
 * and every C1 control character (0x80–0x9F) is replaced with a visible
 * printable escape sequence. Tab is preserved because it appears legitimately
 * in many log messages and does not break line-based log parsers.
 *
 * Invoked by {@link AbstractTransport} on every record before the formatter
 * runs, so every text formatter — built-in or userland — inherits the same
 * baseline protection without needing to opt in. Structured fields like
 * `context` and `extra` are left untouched: built-in formatters serialise them
 * via `JSON.stringify`, which already escapes control characters by spec.
 */
export class LogMessageSanitiser
{
    // eslint-disable-next-line no-control-regex -- the whole point of the class is to match control characters.
    private static readonly UNSAFE_CHARACTER_PATTERN = /[\x00-\x08\x0A-\x1F\x7F-\x9F]/g;

    public static sanitise(message: string): string
    {
        return message.replace(
            LogMessageSanitiser.UNSAFE_CHARACTER_PATTERN,
            LogMessageSanitiser.escapeUnsafeCharacter
        );
    }

    private static escapeUnsafeCharacter(match: string): string
    {
        const codePoint = match.charCodeAt(0);

        if (codePoint === 0x0A)
        {
            return "\\n";
        }

        if (codePoint === 0x0D)
        {
            return "\\r";
        }

        return `\\x${codePoint.toString(16).padStart(2, "0")}`;
    }
}
