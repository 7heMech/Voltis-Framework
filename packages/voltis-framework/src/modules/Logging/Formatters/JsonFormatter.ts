import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import { ExceptionFormatter } from "@voltis/modules/Logging/Formatters/ExceptionFormatter";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Single JSON object per record, suitable for log aggregators (Datadog, Loki,
 * Elasticsearch, …). Errors anywhere inside `context` or `extra` are expanded
 * into a structured `{ name, message, stack, cause? }` shape rather than
 * stringified so downstream tooling can index stack frames and cause chains.
 *
 * Output is a single line — newlines are appended by the transport.
 *
 * Circular object references are replaced with a descriptive sentinel string
 * (e.g. `"[Circular: Request]"`) rather than throwing — a `WeakSet` of
 * already-visited objects is threaded through the recursive traversal to detect
 * cycles before they exhaust the call stack. The constructor name is included
 * in the sentinel so developers can identify which type of object created the
 * cycle. `context` and `extra` each get their own `WeakSet` so a shared object
 * that legitimately appears in both fields is not falsely flagged.
 */
export class JsonFormatter implements FormatterContract
{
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

        return JSON.stringify(serialisable);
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
            const typeName = Object.getPrototypeOf(value)?.constructor?.name ?? "Object";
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
