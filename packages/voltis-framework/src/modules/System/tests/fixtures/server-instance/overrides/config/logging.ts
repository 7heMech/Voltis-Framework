// Composed over `app` as `config/logging.ts`.
import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

/**
 * One file transport, whose relative path is resolved against the app's
 * base path. ServerInstanceLifecycle checks that the status snapshot
 * carries the resolved absolute path.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "file", path: "storage/logs/app.log" }],
};
