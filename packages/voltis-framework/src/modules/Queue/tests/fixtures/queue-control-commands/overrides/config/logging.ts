// Composed over `queue-live-app` as `config/logging.ts`.
/**
 * A spawned process (PROBE_LOG_OUTPUT=file) writes JSON lines to
 * storage/logs/worker.log under the app's root. The workers `queue:start`
 * runs are detached, so their console transports are replaced with discard
 * sinks, and a detached worker whose config leaves no other transport is
 * refused at boot: the file is the transport that survives. A case's
 * in-process boot leaves the variable unset and logs nothing.
 */
import { env } from "#voltis/modules/Config/Helpers/env";
import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

export const loggingConfig: LoggingConfigShape = {
    level: "debug",
    default: "app",
    channels: [{ name: "app" }],
    transports: env<string>("PROBE_LOG_OUTPUT", "none") === "file"
        ? [{ driver: "file", path: "storage/logs/worker.log", format: "json" }]
        : [{ driver: "null" }],
};
