// Composed over `minimal-app` as `config/app.ts`.
/**
 * The base app's settings, with app.environment 'development' and app.debug
 * true: a development boot gives no warning about debug mode, since
 * debug mode is meant for development, which is what this scenario checks.
 */
import { env } from "#voltis/modules/Config/Helpers/env";

export const appConfig = {
    name: env<string>("APP_NAME", "SystemFixtureApp"),
    environment: "development",
    debug: true,
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
