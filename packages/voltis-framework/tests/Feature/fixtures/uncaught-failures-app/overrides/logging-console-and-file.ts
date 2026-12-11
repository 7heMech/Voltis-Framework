// Composed over `minimal-app` as `config/logging.ts`.
import { env } from "#voltis/modules/Config/Helpers/env";
import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";
import type { LogLevelInput } from "#voltis/modules/Logging/LogLevel";

/**
 * Both outputs a failure can reach: the console, which the spawning test
 * reads to learn the server's address and to see the stderr line a
 * failure no transport wrote produces, and JSON lines in the composed
 * app's `storage/logs/app.log`, which the test reads back to assert on the
 * records themselves, request ids included. The level is env-driven so a
 * case can drop every record.
 */
export const loggingConfig: LoggingConfigShape = {
    level: env<LogLevelInput>("LOG_LEVEL", "info"),
    default: "app",
    channels: [{ name: "app" }],
    transports: [
        { driver: "console", format: "pretty" },
        { driver: "file", path: "storage/logs/app.log", format: "json" },
    ],
};
