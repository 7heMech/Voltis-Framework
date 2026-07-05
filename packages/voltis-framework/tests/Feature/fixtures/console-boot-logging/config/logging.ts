import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

// Unlike the other feature fixtures (null transport, no output), this
// fixture deliberately logs to a REAL console transport: the boot-logging
// feature tests capture process stdout/stderr and assert which parts of
// the boot narrative reach the terminal under bootForCommand().
export const loggingConfig: LoggingConfigShape = {
    level: "debug",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "console", format: "pretty" }],
};
