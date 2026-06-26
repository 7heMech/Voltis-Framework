import { env } from "@voltis/modules/Config/Helpers/env";

// Minimal app config for the http-lifecycle feature fixture, which boots a
// real server and drives it over the wire. `app.hostname` / `app.port` are
// required by Application.boot() (it binds the server from them and fails
// loud if they are absent); `app.key` / `app.previousKeys` wire the
// Encryption module. The fixed test key here is deterministic across runs
// (so HKDF derivations are reproducible) and is harmless because the
// fixture isn't used in production.
export const appConfig = {
    name: env<string>("APP_NAME", "SystemFixtureApp"),
    // Required at boot — HttpFrameworkModule validates app.url (present + format).
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
