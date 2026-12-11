import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

/**
 * Minimal logging config so Application.boot()'s applyLoggerConfig() passes.
 * The `null` transport produces no console or file output, which matters more
 * here than elsewhere: graceful shutdown narrates every step through the
 * logger, and this fixture boots and drains repeatedly.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
