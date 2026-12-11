import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

/**
 * Minimal logging config so Application.boot()'s applyLoggerConfig() passes
 * during the input-transform fixture's full-boot tests. The `null` transport
 * produces no console or file output, keeping the fixture free of I/O side
 * effects.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
