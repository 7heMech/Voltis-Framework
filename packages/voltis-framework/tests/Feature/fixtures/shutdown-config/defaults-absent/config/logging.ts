import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

// The `null` transport keeps this fixture free of I/O side effects — no
// test reading it asserts on log output.
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
