// Composed over `queue-live-app` as `config/logging.ts`.
/**
 * The base file's console transport for a spawned process
 * (PROBE_LOG_OUTPUT=console), with a file transport beside it, writing
 * JSON lines to storage/logs/supervised-workers.log under the app's root.
 * A worker the supervisor starts runs detached, so its console transport
 * is suppressed, and its boot is refused when no other transport would
 * receive its records: every worker of a case writes to this one file,
 * each `Queue` line naming its worker by an id holding its pid. A case's
 * in-process boot leaves the variable unset and logs nothing.
 */
import { env } from "@voltis/modules/Config/Helpers/env";
import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

export const loggingConfig: LoggingConfigShape = {
    level: "debug",
    default: "app",
    channels: [{ name: "app" }],
    transports: env<string>("PROBE_LOG_OUTPUT", "none") === "console"
        ? [{ driver: "console", format: "json" }, { driver: "file", path: "storage/logs/supervised-workers.log", format: "json" }]
        : [{ driver: "null" }],
};
