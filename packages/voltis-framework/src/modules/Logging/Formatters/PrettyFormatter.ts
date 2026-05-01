import chalk from "chalk";
import type { ChalkInstance } from "chalk";

import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import { ExceptionFormatter } from "@voltis/modules/Logging/Formatters/ExceptionFormatter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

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
    readonly renderTimestamp?: (timestamp: Date) => string;
    /**
     * Controls how the timestamp appears in terminal output.
     *
     * - `'human'` (default) — `YYYY-MM-DD HH:mm:ss` in UTC; easy to read at a
     *   glance without the `T`/`Z` noise of ISO 8601. For example:
     *   `2026-05-01 09:42:24`
     * - `'iso'` — full ISO 8601 with milliseconds, e.g. `2026-05-01T09:42:24.884Z`.
     *   Use this when piping the console output to a log aggregator that parses
     *   the timestamp string.
     */
    readonly timestampFormat?: "human" | "iso";
};

/**
 * Human-readable formatter for terminal output.
 *
 * Renders each record as a single padded-column line followed (optionally) by
 * a multi-line context block and a fully expanded stack trace when an `Error`
 * is attached to `record.context.error`. Colours are produced via `chalk`,
 * which honours `NO_COLOR`, `--color=...`, and TTY detection automatically.
 */
export class PrettyFormatter implements FormatterContract
{
    private static readonly LEVEL_COLUMN_WIDTH = 6;
    private static readonly DEFAULT_CHANNEL_COLUMN_WIDTH = 12;
    private static readonly DEFAULT_BRAND = "[Voltis]";

    private readonly channelColumnWidth: number;
    private readonly brand: string | null;
    private readonly renderTimestamp: (timestamp: Date) => string;
    private readonly exceptionFormatter: ExceptionFormatter;

    public constructor(options: PrettyFormatterOptions = {})
    {
        this.channelColumnWidth = options.channelColumnWidth ?? PrettyFormatter.DEFAULT_CHANNEL_COLUMN_WIDTH;
        this.brand = options.brand !== undefined ? options.brand : PrettyFormatter.DEFAULT_BRAND;
        this.renderTimestamp = options.renderTimestamp ?? this.resolveDefaultTimestampRenderer(options.timestampFormat);
        this.exceptionFormatter = new ExceptionFormatter();
    }

    public format(record: LogRecord): string
    {
        const colouredTimestamp = chalk.gray(this.renderTimestamp(record.timestamp));
        const colouredBrand = this.brand !== null ? chalk.magenta(this.brand) : "";
        const colouredChannel = chalk.cyan(`[${record.channel}]`.padEnd(this.channelColumnWidth + 2));
        const colouredLevel = this.colouriseLevel(record.level, record.levelName.padEnd(PrettyFormatter.LEVEL_COLUMN_WIDTH));
        const colouredMessage = this.colouriseMessage(record.level, record.message);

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
        const renderedEntries = Object.entries(source).map(([key, value]) => `${key}=${this.renderInlineValue(value)}`);

        return `${label}={ ${renderedEntries.join(", ")} }`;
    }

    private renderInlineValue(value: unknown): string
    {
        if (value === null || value === undefined)
        {
            return String(value);
        }

        if (typeof value === "string")
        {
            return JSON.stringify(value);
        }

        if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
        {
            return String(value);
        }

        try
        {
            return JSON.stringify(value);
        }
        catch
        {
            return "[unserialisable]";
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
        format: "human" | "iso" | undefined
    ): (timestamp: Date) => string
    {
        if (format === "iso")
        {
            return (timestamp) => timestamp.toISOString();
        }

        // Default: human-readable `YYYY-MM-DD HH:mm:ss` in UTC. Removes the
        // `T`/`Z`/millisecond noise of ISO 8601 so startup + request lines are
        // easy to scan in the terminal.
        return (timestamp) => this.humanReadableTimestamp(timestamp);
    }

    private humanReadableTimestamp(timestamp: Date): string
    {
        const year = timestamp.getUTCFullYear().toString().padStart(4, "0");
        const month = (timestamp.getUTCMonth() + 1).toString().padStart(2, "0");
        const day = timestamp.getUTCDate().toString().padStart(2, "0");
        const hours = timestamp.getUTCHours().toString().padStart(2, "0");
        const minutes = timestamp.getUTCMinutes().toString().padStart(2, "0");
        const seconds = timestamp.getUTCSeconds().toString().padStart(2, "0");

        return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
    }
}
