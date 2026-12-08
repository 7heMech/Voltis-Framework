import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * Minimal app config for the console-channel feature fixture. The console
 * never binds the HTTP socket, but `app.hostname` / `app.port` / `app.url`
 * are still part of the required boot floor, and `app.key` wires the
 * Encryption module. The fixed test key is deterministic across runs and
 * harmless because the fixture is never used in production.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "ConsoleFixtureApp"),
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
