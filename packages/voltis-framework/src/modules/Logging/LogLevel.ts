/**
 * Log levels in ascending order of severity. SILENT (0) is a sentinel value
 * used as a minimum-level filter to suppress every record; no log call ever
 * produces a record with `LogLevel.SILENT`.
 *
 * Numeric ordering matters: every transport, channel, and the root logger
 * compares `record.level >= minimumLevel` to decide whether to handle a record.
 */
export const LogLevel = {
    SILENT: 0,
    DEBUG: 1,
    INFO: 2,
    NOTICE: 3,
    WARN: 4,
    ERROR: 5,
    FATAL: 6,
} as const;

export type LogLevel = typeof LogLevel[keyof typeof LogLevel];

export type LogLevelName = keyof typeof LogLevel;

/**
 * Lowercase string aliases accepted in user-facing config (e.g. `'info'`,
 * `'debug'`). Mapping to the numeric `LogLevel` happens once in
 * {@link parseLogLevelName} so the rest of the framework only deals in numbers.
 */
export type LogLevelInput = Lowercase<LogLevelName>;

const NAME_BY_LEVEL: Readonly<Record<LogLevel, LogLevelName>> = {
    [LogLevel.SILENT]: "SILENT",
    [LogLevel.DEBUG]: "DEBUG",
    [LogLevel.INFO]: "INFO",
    [LogLevel.NOTICE]: "NOTICE",
    [LogLevel.WARN]: "WARN",
    [LogLevel.ERROR]: "ERROR",
    [LogLevel.FATAL]: "FATAL",
} as const;

export function logLevelName(level: LogLevel): LogLevelName
{
    return NAME_BY_LEVEL[level];
}

export function parseLogLevelName(input: string): LogLevel
{
    const upperCaseInput = input.toUpperCase();

    if (upperCaseInput in LogLevel)
    {
        return LogLevel[upperCaseInput as LogLevelName];
    }

    throw new Error(
        `Unknown log level '${input}'. Valid levels are: ` +
        Object.keys(LogLevel).map((name) => name.toLowerCase()).join(", ")
    );
}
