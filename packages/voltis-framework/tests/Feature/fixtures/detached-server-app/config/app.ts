import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * App config for the detached server-control feature tests. Port 0 keeps
 * every composed instance collision-free; the shutdown budgets are modest so
 * `server:stop`'s graceful wait stays fast in the suite. The fixed test key
 * is deterministic across runs and harmless because the fixture is never
 * used outside the test suite.
 */
export const appConfig = {
    name: "DetachedServerFixtureApp",
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    shutdown: {
        timeoutMs: 10_000,
        httpDrainTimeoutMs: 5_000,
    },
};
