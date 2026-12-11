// Composed over `minimal-app` as `config/logging.ts`.
/**
 * The shared base routes to the `null` transport (no I/O), but the
 * boot-logging feature tests capture process stdout/stderr and assert which
 * parts of the boot narrative reach the terminal under `bootForCommand()` —
 * so this scenario opts into a REAL console transport with a `debug` floor,
 * letting the full narrative through for the policy to suppress or restore.
 */
import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

export const loggingConfig: LoggingConfigShape = {
    level: "debug",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "console", format: "pretty" }],
};
