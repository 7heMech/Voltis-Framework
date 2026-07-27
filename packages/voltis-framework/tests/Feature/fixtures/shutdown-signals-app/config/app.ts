import { env } from "@voltis/modules/Config/Helpers/env";

// App config for the signal-driven shutdown feature tests. Everything the
// spawning test needs to vary is env-driven (see `env.schema.ts`); the fixed
// test key is deterministic across runs and harmless because the fixture is
// never used outside the test suite.
export const appConfig = {
    name: "ShutdownSignalsFixtureApp",
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    shutdown: {
        timeoutMs: env<number>("APP_SHUTDOWN_TIMEOUT_MS", 30_000),
        httpDrainTimeoutMs: env<number>("APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS", 10_000),
    },
    // Read by `main.ts` to decide whether to register a shutdown callback
    // that never resolves — the hung-step case the watchdog must catch.
    hangShutdownCallback: env<boolean>("SHUTDOWN_FIXTURE_HANG_CALLBACK", false),
};
