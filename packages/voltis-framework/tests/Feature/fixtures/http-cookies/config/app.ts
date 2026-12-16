import { env } from "#voltis/modules/Config/Helpers/env";

/**
 * App config for the cookie feature fixture, which boots a real server and
 * drives the assembled cookie surface over the wire. `app.hostname` /
 * `app.port` are required by Application.boot() (it binds the server from them
 * and fails loud if they are absent); `app.key` / `app.previousKeys` wire the
 * Encryption module, which the cookie crypto depends on. The fixed test key is
 * deterministic across runs (so HKDF derivations are reproducible) and is
 * harmless because the fixture isn't used in production.
 *
 * `app.environment` is left unset, so it defaults to "development" — which
 * resolves the cookie policy's `secure: "auto"` to `false`. That keeps the
 * fixture's plain-HTTP loopback round-trips working (a Secure cookie would be
 * withheld over http) while every other secure-by-default attribute stays on.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "CookieFixtureApp"),
    // Required at boot — HttpFrameworkModule validates app.url (present + format).
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
