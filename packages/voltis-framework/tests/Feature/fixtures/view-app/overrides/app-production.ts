// Composed over `minimal-app` as `config/app.ts`.
import { env } from "#voltis/modules/Config/Helpers/env";

/**
 * The minimal app's config in the production environment, where no
 * page is ever pointed at a Vite development server.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "SystemFixtureApp"),
    url: "http://127.0.0.1",
    environment: "production",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
