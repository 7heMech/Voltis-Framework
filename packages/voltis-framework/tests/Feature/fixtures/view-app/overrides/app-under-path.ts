// Composed over `minimal-app` as `config/app.ts`.
import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * The minimal app's config with an address below a path, as an app
 * served at https://example.com/shop has: the links a view writes go
 * under the path.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "SystemFixtureApp"),
    url: "http://127.0.0.1/shop",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
