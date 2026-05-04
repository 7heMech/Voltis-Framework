import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Formatter — turns a {@link LogRecord} into a string suitable for a transport
 * to write. Formatters never include trailing newlines; each transport adds
 * its own line terminator (or none, if writing to a stream that handles
 * framing itself).
 */
export interface FormatterContract
{
    format(record: LogRecord): string;
}
