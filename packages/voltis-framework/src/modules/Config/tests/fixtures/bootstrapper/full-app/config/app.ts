import { env } from "#voltis/modules/Config/Helpers/env";

export const appConfig = {
    name: env<string>("APP_NAME", "BootstrapFixture"),
    port: env<number>("APP_PORT", 3000),
    debug: env<boolean>("APP_DEBUG", false),
    environment: env<string>("APP_ENV", "development"),
};
