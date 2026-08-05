import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

// Console transport only: a detached child's stdout/stderr are redirected to
// the capture log at `storage/logs/server-console.log`, which is where a
// failed boot's fatal banner must land for `server:start` to surface it in
// the operator's terminal. No file transport — the fixture must leave no
// artefacts outside `storage/`.
//
// This file is also the boot-failure lever: the boot-failure test deletes it
// from a COMPOSED copy of the fixture, so the child boot dies with
// `LoggingConfigMissingError` while this committed original stays intact.
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "console", format: "pretty" }],
};
