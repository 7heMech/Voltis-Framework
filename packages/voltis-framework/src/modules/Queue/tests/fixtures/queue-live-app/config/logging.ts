import { env } from "@voltis/modules/Config/Helpers/env";
import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

/**
 * A spawned worker (PROBE_LOG_OUTPUT=console) writes JSON lines on the
 * console at debug, so its stdout carries every `Queue` channel record a
 * case asserts on, one parseable line each, and its readiness line ("The
 * queue worker is taking jobs.") is something a spawning test can wait for.
 * A case's in-process boot leaves the variable unset and logs nothing.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "debug",
    default: "app",
    channels: [{ name: "app" }],
    transports: env<string>("PROBE_LOG_OUTPUT", "none") === "console"
        ? [{ driver: "console", format: "json" }]
        : [{ driver: "null" }],
};
