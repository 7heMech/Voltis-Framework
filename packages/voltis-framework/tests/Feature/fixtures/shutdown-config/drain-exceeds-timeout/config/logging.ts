import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

// Unlike the sibling fixtures, this one routes logs to the console: the
// test reading it asserts on the boot-time warning that the HTTP drain
// window exceeds the overall shutdown ceiling. JSON format keeps the
// record free of terminal colour codes so a substring assertion is exact,
// and the `warn` floor keeps the rest of the boot narrative out of the
// captured output.
export const loggingConfig: LoggingConfigShape = {
    level: "warn",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "console", format: "json" }],
};
