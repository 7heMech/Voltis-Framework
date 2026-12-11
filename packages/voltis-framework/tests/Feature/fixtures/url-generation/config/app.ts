import { env } from "#voltis/modules/Config/Helpers/env";

/**
 * URL-generation fixture config. Mirrors the minimal-app fixture but adds the
 * `app.url` key the UrlGenerator resolves lazily when building any ABSOLUTE
 * URL (signed routes, redirect Locations). The host here is deliberately
 * DIFFERENT from the ephemeral served loopback URL: URL generation is
 * request-independent and builds against `app.url`, never the served host —
 * which is exactly the property these feature tests assert. `app.port` defaults
 * to 0 so the OS assigns an ephemeral port for the served round-trips.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "UrlGenerationFixtureApp"),
    url: env<string>("APP_URL", "https://app.test"),
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
