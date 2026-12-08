import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * App config for the input-transform feature fixture, which boots a real server
 * and drives the assembled input-transform pipeline over the wire. `app.hostname`
 * / `app.port` are required by Application.boot() (it binds the server from them
 * and fails loud if they are absent); `app.key` / `app.previousKeys` wire the
 * Encryption module, which other framework modules depend on at boot. The fixed
 * test key is deterministic across runs and is harmless because the fixture isn't
 * used in production. `app.port` defaults to 0 so the OS assigns an ephemeral
 * port — collision-free and parallel-safe.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "InputTransformsFixtureApp"),
    // Required at boot — HttpFrameworkModule validates app.url (present + format).
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
