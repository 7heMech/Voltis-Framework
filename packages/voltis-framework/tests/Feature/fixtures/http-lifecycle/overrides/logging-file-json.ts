// Composed over `minimal-app` as `config/logging.ts`.
import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

/**
 * JSON lines written to a file inside the composed app's `storage/`, so a
 * suite can read back exactly what the framework logged while serving a
 * request. Debug level, so an assertion that nothing reached error level is
 * made against everything the app wrote. The harness removes `storage/` at
 * teardown.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "debug",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "file", path: "storage/logs/app.log", format: "json" }],
};
