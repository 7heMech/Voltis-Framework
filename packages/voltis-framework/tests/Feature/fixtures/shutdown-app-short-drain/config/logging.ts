import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

// Minimal logging config so Application.boot()'s applyLoggerConfig() passes.
// The `null` transport produces no console or file output — this scenario
// deliberately blows its drain budget, which the drain narrates at warn level.
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
