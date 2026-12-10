// Composed over `minimal-app` as `config/app.ts`.
import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * App config for the uncaught-failure feature tests. The policy for an
 * unhandled rejection is env-driven (see `env.schema.ts`), so one suite
 * runs the application under each. The fixed key is harmless because the
 * fixture is never used outside the test suite.
 */
export const appConfig = {
    name: "UncaughtFailuresFixtureApp",
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    unhandledRejections: env<string>("APP_UNHANDLED_REJECTIONS", "log"),
};
