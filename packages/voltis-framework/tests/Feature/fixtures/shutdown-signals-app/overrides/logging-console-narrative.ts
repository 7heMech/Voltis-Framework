// Composed over `minimal-app` as `config/logging.ts`.
import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

/**
 * The console transport is the whole point of this fixture: the spawning test
 * reads the child's stdout/stderr to observe the shutdown narrative and to
 * learn the OS-assigned port from the "HTTP server started on ..." line.
 * `ConsoleTransport` sends WARN and above to stderr and everything else to
 * stdout, so the tests assert against the stream each line genuinely lands on.
 * No file transport — the fixture must leave no artefacts on disk.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "console", format: "pretty" }],
};
