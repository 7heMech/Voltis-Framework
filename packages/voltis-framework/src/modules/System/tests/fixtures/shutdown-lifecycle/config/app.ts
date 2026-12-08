import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * Minimal app config for the graceful-shutdown fixture. `app.hostname` /
 * `app.port` are required by Application.boot() (it binds the server from
 * them and fails loud if they are absent); port 0 lets the OS assign an
 * ephemeral port so a test may `run()` this app without colliding with
 * anything else. `app.key` / `app.previousKeys` wire the Encryption
 * module — the fixed test key is deterministic across runs and harmless
 * because the fixture isn't used in production.
 *
 * No `app.shutdown` block: this fixture exercises the shutdown SEQUENCE
 * against the framework's default timings, and a clean teardown with no
 * in-flight requests never approaches them.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "ShutdownLifecycleFixtureApp"),
    // Required at boot — HttpFrameworkModule validates app.url (present + format).
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
