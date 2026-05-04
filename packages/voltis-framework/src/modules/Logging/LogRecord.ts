import type { LogLevel } from "@voltis/modules/Logging/LogLevel";

/**
 * The structured representation of a single log call. Every formatter and
 * transport operates on a `LogRecord` rather than a pre-formatted string so
 * presentation concerns (ANSI colours, JSON serialisation, file rotation) live
 * exclusively inside the formatter and transport layer.
 *
 * `extra` is intentionally mutable — processors append metadata to it before
 * the record reaches any transport. Everything else is frozen at construction
 * time.
 */
export type LogRecord = {
    readonly level: LogLevel;
    readonly levelName: string;
    readonly channel: string;
    readonly message: string;
    readonly context: Readonly<Record<string, unknown>>;
    readonly timestamp: Date;
    extra: Record<string, unknown>;
};
