// Composed over `minimal-app` as `config/app.ts`.
/**
 * The base app's settings, with app.environment 'production' and app.debug
 * true, for the warning a production boot gives when debug mode is on.
 */
import { env } from "@voltis/modules/Config/Helpers/env";

export const appConfig = {
    name: env<string>("APP_NAME", "SystemFixtureApp"),
    environment: "production",
    debug: true,
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
