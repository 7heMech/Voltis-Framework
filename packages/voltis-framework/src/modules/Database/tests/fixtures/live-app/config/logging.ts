import type { LoggingConfigShape } from "#voltis/modules/Logging/Config/LoggingConfig";

/**
 * The `null` transport keeps a booted fixture's log stream silent: an
 * in-process boot stays out of the test runner's output, and a spawned
 * serve's stdout carries ONLY the io surface (the startup box, command
 * lines) — exactly what the channel tests parse. Suites that need to
 * see records swap the booted logger's transports for a capturing one.
 */
export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "null" }],
};
