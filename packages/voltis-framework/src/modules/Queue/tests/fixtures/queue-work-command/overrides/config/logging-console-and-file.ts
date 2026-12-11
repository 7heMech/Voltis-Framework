// Composed over `queue-live-app` as `config/logging.ts`.
/**
 * The base file's console transport for a spawned process
 * (PROBE_LOG_OUTPUT=console), with a file transport beside it, writing
 * JSON lines to storage/logs/worker.log under the app's root. A detached
 * worker's console transport is suppressed, and its boot is refused when
 * no other transport would receive its records, so a case that runs one
 * reads the file instead. A case's in-process boot leaves the variable
 * unset and logs nothing.
 */
import { env } from "#voltis/modules/Config/Helpers/env";
import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

export const loggingConfig: LoggingConfigShape = {
    level: "debug",
    default: "app",
    channels: [{ name: "app" }],
    transports: env<string>("PROBE_LOG_OUTPUT", "none") === "console"
        ? [{ driver: "console", format: "json" }, { driver: "file", path: "storage/logs/worker.log", format: "json" }]
        : [{ driver: "null" }],
};
