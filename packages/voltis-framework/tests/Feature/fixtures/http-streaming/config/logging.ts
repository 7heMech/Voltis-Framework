import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

/**
 * Minimal logging config so Application.boot()'s applyLoggerConfig() passes.
 * The `null` transport produces no console or file output, keeping the fixture
 * free of I/O side effects (the stream engine logs producer failures via
 * log().channel("HTTP"), which must not spill into test output).
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
