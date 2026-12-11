// Composed over `minimal-app` as `config/logging.ts`.
/**
 * The shared base routes to the `null` transport (no I/O), so a scenario that
 * asserts on a boot-time log line must opt into console output. JSON format
 * keeps the record free of terminal colour codes so substring assertions stay
 * exact, and the `warn` floor keeps the rest of the boot narrative out of the
 * capture.
 */
import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

export const loggingConfig: LoggingConfigShape = {
    level: "warn",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "console", format: "json" }],
};
