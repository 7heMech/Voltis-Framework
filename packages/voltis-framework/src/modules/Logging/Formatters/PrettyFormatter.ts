import chalk from "chalk";
import type { ChalkInstance } from "chalk";

import { type IanaTimeZone, type Instant } from "voltis/datetime";

import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import { ExceptionFormatter } from "@voltis/modules/Logging/Formatters/ExceptionFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

const DEFAULT_TIMESTAMP_ZONE: IanaTimeZone = "UTC" as IanaTimeZone;

export type PrettyFormatterOptions = {
    /**
     * Width to which the channel column is padded. Tweak when long channel
     * names start wrapping the message column.
     */
    readonly channelColumnWidth?: number;
    /**
     * Brand prefix for every line. Defaults to `[Voltis]`. Set `null` to
     * suppress the brand entirely.
     */
    readonly brand?: string | null;
    /**
     * Override the timestamp renderer entirely. When provided, `timestampFormat`
     * is ignored.
     */
    readonly renderTimestamp?: (timestamp: Instant) => string;
    /**
     * Controls how the timestamp appears in terminal output.
     *
     * - `'human'` (default) — `YYYY-MM-DD HH:mm:ss` rendered in `timestampZone`
     *   (default UTC); easy to read at a glance without the `T`/`Z` noise of
     *   ISO 8601. For example: `2026-05-01 09:42:24`
     * - `'iso'` — full ISO 8601 with milliseconds in UTC, e.g.
     *   `2026-05-01T09:42:24.884Z`. Always UTC regardless of `timestampZone`
     *   because ISO output is meant for log aggregators that parse the
     *   timestamp string.
     */
    readonly timestampFormat?: "human" | "iso";
    /**
     * IANA zone applied to the human-readable timestamp renderer. Defaults
     * to `'UTC'`. Ignored when `timestampFormat` is `'iso'` (ISO output
     * always renders in UTC for aggregator compatibility) or when
     * `renderTimestamp` is provided.
     */
    readonly timestampZone?: IanaTimeZone;
};

/**
 * Human-readable formatter for terminal output.
 *
 * Renders each record as a single padded-column line followed (optionally) by
 * a multi-line context block and a fully expanded stack trace when an `Error`
 * is attached to `record.context.error`. Colours are produced via `chalk`,
 * which honours `NO_COLOR`, `--color=...`, and TTY detection automatically.
 *
 * Every field that can hold a logged string (the message, the channel, each
 * context and extra key and value, and the exception block) is escaped with
 * {@link LogMessageSanitiser} before `chalk` colours it, so a logged string
 * cannot forge a line, drive the terminal or reorder the displayed line,
 * while the colours `chalk` adds still reach the terminal.
 */
export class PrettyFormatter implements FormatterContract
{
    private static readonly LEVEL_COLUMN_WIDTH = 6;
    private static readonly DEFAULT_CHANNEL_COLUMN_WIDTH = 12;
    private static readonly DEFAULT_BRAND = "[Voltis]";
    private static readonly UNSERIALISABLE_VALUE = "[unserialisable]";

    public readonly escapesUnsafeCharacters: boolean = true;

    private readonly channelColumnWidth: number;
    private readonly brand: string | null;
    private readonly renderTimestamp: (timestamp: Instant) => string;
    private readonly exceptionFormatter: ExceptionFormatter;

    public constructor(options: PrettyFormatterOptions = {})
    {
        this.channelColumnWidth = options.channelColumnWidth ?? PrettyFormatter.DEFAULT_CHANNEL_COLUMN_WIDTH;
        this.brand = options.brand !== undefined ? options.brand : PrettyFormatter.DEFAULT_BRAND;
        this.renderTimestamp = options.renderTimestamp
            ?? this.resolveDefaultTimestampRenderer(options.timestampFormat, options.timestampZone ?? DEFAULT_TIMESTAMP_ZONE);
        this.exceptionFormatter = new ExceptionFormatter();
    }

    public format(record: LogRecord): string
    {
        const colouredTimestamp = chalk.gray(this.renderTimestamp(record.timestamp));
        const colouredBrand = this.brand !== null ? chalk.magenta(this.brand) : "";
        const channel = LogMessageSanitiser.sanitise(record.channel);
        const colouredChannel = chalk.cyan(`[${channel}]`.padEnd(this.channelColumnWidth + 2));
        const colouredLevel = this.colouriseLevel(record.level, record.levelName.padEnd(PrettyFormatter.LEVEL_COLUMN_WIDTH));
        const colouredMessage = this.colouriseMessage(record.level, LogMessageSanitiser.sanitise(record.message));

        const headerSegments: string[] = [colouredTimestamp];

        if (colouredBrand !== "")
        {
            headerSegments.push(colouredBrand);
        }

        headerSegments.push(colouredChannel, colouredLevel, colouredMessage);

        const headerLine = headerSegments.join(" ");

        const contextLine = this.renderContextLine(record);
        const exceptionBlock = this.renderExceptionBlock(record);

        const renderedLines: string[] = [headerLine];

        if (contextLine !== null)
        {
            renderedLines.push(contextLine);
        }

        if (exceptionBlock !== null)
        {
            renderedLines.push(exceptionBlock);
        }

        return renderedLines.join("\n");
    }

    private renderContextLine(record: LogRecord): string | null
    {
        const filteredContext = this.filterContextForInlineRendering(record.context);
        const filteredExtra = record.extra;

        const hasContext = Object.keys(filteredContext).length > 0;
        const hasExtra = Object.keys(filteredExtra).length > 0;

        if (!hasContext && !hasExtra)
        {
            return null;
        }

        const renderedSegments: string[] = [];

        if (hasContext)
        {
            renderedSegments.push(this.renderInlineRecord("context", filteredContext));
        }

        if (hasExtra)
        {
            renderedSegments.push(this.renderInlineRecord("extra", filteredExtra));
        }

        return chalk.gray(`  ${renderedSegments.join(" ")}`);
    }

    private renderInlineRecord(label: string, source: Readonly<Record<string, unknown>>): string
    {
        const renderedEntries = Object.entries(source).map(
            ([key, value]) => `${LogMessageSanitiser.sanitise(key)}=${this.renderInlineValue(value)}`
        );

        return `${label}={ ${renderedEntries.join(", ")} }`;
    }

    private renderInlineValue(value: unknown): string
    {
        if (value === null || value === undefined)
        {
            return String(value);
        }

        if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
        {
            return String(value);
        }

        try
        {
            // `JSON.stringify` returns `undefined` for a function or a
            // symbol, though its declared return type is `string`.
            const serialisedValue: string | undefined = JSON.stringify(value);

            if (serialisedValue === undefined)
            {
                return PrettyFormatter.UNSERIALISABLE_VALUE;
            }

            return LogMessageSanitiser.sanitiseJson(serialisedValue);
        }
        catch
        {
            return PrettyFormatter.UNSERIALISABLE_VALUE;
        }
    }

    private renderExceptionBlock(record: LogRecord): string | null
    {
        const errorCandidate = (record.context as Record<string, unknown>).error;

        if (!(errorCandidate instanceof Error))
        {
            return null;
        }

        const exceptionString = this.exceptionFormatter.toMultilineString(errorCandidate, "    ");
        return chalk.red(exceptionString);
    }

    private filterContextForInlineRendering(
        context: Readonly<Record<string, unknown>>
    ): Readonly<Record<string, unknown>>
    {
        // The `error` key is rendered separately as a full stack-trace block,
        // so omit it from the inline context summary to avoid duplicate noise.
        const filtered: Record<string, unknown> = {};

        for (const [key, value] of Object.entries(context))
        {
            if (key === "error" && value instanceof Error)
            {
                continue;
            }

            filtered[key] = value;
        }

        return filtered;
    }

    private colouriseLevel(level: LogLevel, paddedLevelName: string): string
    {
        return this.chalkForLevel(level).bold(paddedLevelName);
    }

    private colouriseMessage(level: LogLevel, message: string): string
    {
        if (level >= LogLevel.ERROR)
        {
            return chalk.red(message);
        }

        if (level === LogLevel.WARN)
        {
            return chalk.yellow(message);
        }

        return message;
    }

    private chalkForLevel(level: LogLevel): ChalkInstance
    {
        if (level === LogLevel.DEBUG)
        {
            return chalk.gray;
        }

        if (level === LogLevel.INFO)
        {
            return chalk.blue;
        }

        if (level === LogLevel.NOTICE)
        {
            return chalk.green;
        }

        if (level === LogLevel.WARN)
        {
            return chalk.yellow;
        }

        if (level === LogLevel.ERROR)
        {
            return chalk.red;
        }

        if (level === LogLevel.FATAL)
        {
            return chalk.bgRed.white;
        }

        return chalk.white;
    }

    private resolveDefaultTimestampRenderer(
        format: "human" | "iso" | undefined,
        zone: IanaTimeZone
    ): (timestamp: Instant) => string
    {
        if (format === "iso")
        {
            // ISO output is consumed by log aggregators that parse the
            // timestamp string — always emit UTC so the wire format is
            // stable regardless of the configured pretty zone.
            return (timestamp) => timestamp.toIso({ precision: "milliseconds" });
        }

        // Default: human-readable `YYYY-MM-DD HH:mm:ss` rendered in `zone`
        // (UTC unless overridden). Removes the `T`/`Z`/millisecond noise of
        // ISO 8601 so startup + request lines are easy to scan.
        return (timestamp) => PrettyFormatter.humanReadableTimestamp(timestamp, zone);
    }

    private static humanReadableTimestamp(timestamp: Instant, zone: IanaTimeZone): string
    {
        const zoned = timestamp.atZone(zone);
        const pad = (value: number, width: number): string => value.toString().padStart(width, "0");

        const date = `${pad(zoned.year, 4)}-${pad(zoned.month, 2)}-${pad(zoned.day, 2)}`;
        const time = `${pad(zoned.hour, 2)}:${pad(zoned.minute, 2)}:${pad(zoned.second, 2)}`;

        return `${date} ${time}`;
    }
}
