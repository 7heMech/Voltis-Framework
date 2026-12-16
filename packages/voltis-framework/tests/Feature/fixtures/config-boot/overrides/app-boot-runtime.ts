// Composed over `minimal-app` as `config/app.ts`.
import { env } from "#voltis/modules/Config/Helpers/env";
import type { ApplicationEnvironment } from "#voltis/modules/Config/Types/ApplicationEnvironment";

export const appConfig = {
    name: env<string>("APP_NAME", "AppBootRuntimeFixture"),
    url: "http://127.0.0.1",
    environment: env<ApplicationEnvironment>("APP_ENV", "development"),
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
