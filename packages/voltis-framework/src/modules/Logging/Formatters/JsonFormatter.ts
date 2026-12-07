import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import { ExceptionFormatter } from "@voltis/modules/Logging/Formatters/ExceptionFormatter";
import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Single JSON object per record, suitable for log aggregators (Datadog, Loki,
 * Elasticsearch, …). Errors anywhere inside `context` or `extra` are expanded
 * into a structured `{ name, message, stack, cause? }` shape rather than
 * stringified so downstream tooling can index stack frames and cause chains.
 *
 * Output is a single line — newlines are appended by the transport.
 *
 * No field is escaped before the record is serialised: `JSON.stringify`
 * escapes the C0 controls itself, and the serialised line is then passed
 * through `LogMessageSanitiser.sanitiseJson()`, which writes the unsafe
 * characters `JSON.stringify` leaves raw (DEL, the C1 controls, the bidi
 * controls, the line and paragraph separators) as `\uNNNN` escapes. So the
 * line holds no character that could split it, drive a terminal or reorder
 * how it is displayed, and `JSON.parse(line)` gives back every string that
 * was logged exactly as it was logged.
 *
 * Circular object references are replaced with a descriptive sentinel string
 * (e.g. `"[Circular: Request]"`) rather than throwing — a `WeakSet` of
 * already-visited objects is threaded through the recursive traversal to detect
 * cycles before they exhaust the call stack. The class name is included in the
 * sentinel so developers can identify which type of object created the cycle;
 * it is read with `readConstructorName()`, so a class's own `displayName` is
 * shown in a minified build. `context` and `extra` each get their own `WeakSet`
 * so a shared object that legitimately appears in both fields is not falsely
 * flagged.
 */
export class JsonFormatter implements FormatterContract
{
    public readonly escapesUnsafeCharacters: boolean = true;

    private readonly exceptionFormatter: ExceptionFormatter;

    public constructor()
    {
        this.exceptionFormatter = new ExceptionFormatter();
    }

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
            context: this.serialiseContextMap(record.context, new WeakSet<object>()),
            extra: this.serialiseContextMap(record.extra, new WeakSet<object>()),
        };

        return LogMessageSanitiser.sanitiseJson(JSON.stringify(serialisable));
    }

    private serialiseContextMap(
        source: Readonly<Record<string, unknown>>,
        seen: WeakSet<object>
    ): Record<string, unknown>
    {
        seen.add(source);

        const result: Record<string, unknown> = {};

        for (const [key, rawValue] of Object.entries(source))
        {
            result[key] = this.serialiseValue(rawValue, seen);
        }

        return result;
    }

    private serialiseValue(value: unknown, seen: WeakSet<object>): unknown
    {
        // Primitives and null can never form cycles — return immediately.
        if (value === null || typeof value !== "object")
        {
            return value;
        }

        // Cycle check must come before `instanceof Error` so that a circular
        // Error reference stored in context is caught here rather than being
        // delegated to `toSerialisableObject`, which has its own cause-chain
        // cycle guard but no guard against the same Error appearing twice as a
        // context value.
        if (seen.has(value))
        {
            // An object made with `Object.create(null)` has no prototype,
            // and so no constructor to name.
            const typeName = readConstructorName(Object.getPrototypeOf(value)?.constructor ?? Object);
            return `[Circular: ${typeName}]`;
        }

        seen.add(value);

        if (value instanceof Error)
        {
            return this.exceptionFormatter.toSerialisableObject(value);
        }

        if (Array.isArray(value))
        {
            return value.map((entry) => this.serialiseValue(entry, seen));
        }

        return this.serialiseContextMap(value as Readonly<Record<string, unknown>>, seen);
    }
}
