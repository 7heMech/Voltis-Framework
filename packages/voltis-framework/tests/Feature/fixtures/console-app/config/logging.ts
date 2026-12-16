import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

/**
 * The `null` transport produces no console or file output — console
 * exception REPORTS (which route through the logging pipeline on the
 * booted tier) stay silent, so the feature tests observe only what the
 * console channel itself writes to the process streams.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
