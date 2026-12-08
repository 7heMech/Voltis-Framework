import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

/**
 * Console + file transports: the detached child suppresses its console
 * transport, and the sink guard requires at least one file-backed
 * transport to survive — a detached server must never run unlogged.
 * The file lands inside `storage/`, which the harness removes at
 * teardown, so the fixture still leaves no artefacts behind. The
 * console transport stays declared so suppression's replace-with-null
 * path is exercised, and the capture log at
 * `storage/logs/server-console.log` remains the fatal-banner net.
 *
 * This file is also the boot-failure lever: the boot-failure test deletes it
 * from a COMPOSED copy of the fixture, so the child boot dies with
 * `LoggingConfigMissingError` while this committed original stays intact.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [
        { driver: "console", format: "pretty" },
        { driver: "file", path: "storage/logs/app.log", format: "json" },
    ],
};
