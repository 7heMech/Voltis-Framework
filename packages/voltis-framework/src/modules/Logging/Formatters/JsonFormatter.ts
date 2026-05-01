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
            ts: record.timestamp.toISOString(),
            level: record.levelName.toLowerCase(),
            channel: record.channel,
            message: record.message,
            context: this.serialiseContextMap(record.context),
            extra: this.serialiseContextMap(record.extra),
        };

        return JSON.stringify(serialisable);
    }

    private serialiseContextMap(source: Readonly<Record<string, unknown>>): Record<string, unknown>
    {
        const result: Record<string, unknown> = {};

        for (const [key, rawValue] of Object.entries(source))
        {
            result[key] = this.serialiseValue(rawValue);
        }

        return result;
    }

    private serialiseValue(value: unknown): unknown
    {
        if (value instanceof Error)
        {
            return this.exceptionFormatter.toSerialisableObject(value);
        }

        if (value === null || typeof value !== "object")
        {
            return value;
        }

        if (Array.isArray(value))
        {
            return value.map((entry) => this.serialiseValue(entry));
        }

        return this.serialiseContextMap(value as Readonly<Record<string, unknown>>);
    }
}
