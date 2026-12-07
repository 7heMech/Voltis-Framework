import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Formatter — turns a {@link LogRecord} into a string suitable for a transport
 * to write. Formatters never include trailing newlines; each transport adds
 * its own line terminator (or none, if writing to a stream that handles
 * framing itself).
 */
export interface FormatterContract
{
    /**
     * Whether this formatter escapes the unsafe characters (the ones
     * `LogMessageSanitiser` names) in every field it writes.
     *
     * When `true`, `AbstractTransport` hands the formatter each record
     * unchanged. When `false`, `AbstractTransport` passes the record's
     * message through `LogMessageSanitiser.sanitise()` first, and every
     * other field reaches the output exactly as this formatter writes it.
     */
    readonly escapesUnsafeCharacters: boolean;

    format(record: LogRecord): string;
}
