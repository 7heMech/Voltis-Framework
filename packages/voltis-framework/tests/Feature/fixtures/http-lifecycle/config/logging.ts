import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

// Minimal logging config so Application.boot()'s applyLoggerConfig() passes
// when this http-lifecycle fixture boots. The `null` transport produces
// no console or file output, keeping the fixture free of I/O side effects.
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
