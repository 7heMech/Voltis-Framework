import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Single JSON object per record, suitable for log aggregators (Datadog, Loki,
 * Elasticsearch, …). Output is a single line — newlines are appended by the
 * transport.
 *
 * Every `context` and `extra` value is written as {@link LogValueNormaliser}
 * hands it back, so whatever a log call is given reaches the line: a value
 * JSON has no form for is written as text (a date as its ISO text, a
 * `bigint` as its digits, a function as `[Function: name]`), a class
 * instance carries its class name under `@class`, and an `Error` anywhere
 * is expanded into its name, message, log details, stack frames and cause,
 * so downstream tooling can index them. Nothing is dropped, and no value
 * makes the record fail.
 *
 * No field is escaped before the record is serialised: `JSON.stringify`
 * escapes the C0 controls itself, and the serialised line is then passed
 * through `LogMessageSanitiser.sanitiseJson()`, which writes the unsafe
 * characters `JSON.stringify` leaves raw (DEL, the C1 controls, the bidi
 * controls, the line and paragraph separators) as `\uNNNN` escapes. So the
 * line holds no character that could split it, drive a terminal or reorder
 * how it is displayed, and `JSON.parse(line)` gives back every string that
 * was logged exactly as it was logged.
 */
export class JsonFormatter implements FormatterContract
{
    public readonly escapesUnsafeCharacters: boolean = true;

    public format(record: LogRecord): string
    {
        const serialisable = {
            // Pin to millisecond precision so JSON log lines have a
            // single canonical timestamp shape regardless of userland
            // `datetime.iso.precision` configuration. Aggregators that
            // expect millisecond resolution (Datadog, Loki, etc.) get
            // the same output across every app.
            ts: record.timestamp.toIso({ precision: "milliseconds" }),
            level: record.levelName.toLowerCase(),
            channel: record.channel,
            message: record.message,
            context: LogValueNormaliser.normaliseRecord(record.context),
            extra: LogValueNormaliser.normaliseRecord(record.extra),
        };

        return LogMessageSanitiser.sanitiseJson(JSON.stringify(serialisable));
    }
}
