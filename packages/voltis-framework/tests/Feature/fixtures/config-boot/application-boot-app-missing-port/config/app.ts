import { env } from "@voltis/modules/Config/Helpers/env";
import type { ApplicationEnvironment } from "@voltis/modules/Config/Types/ApplicationEnvironment";

/**
 * `app.hostname` is present but `app.port` is intentionally omitted.
 *
 * This fixture pins the PER-KEY check in
 * `Application.requireApplicationConfig()`: a present-but-incomplete
 * `config/app.ts` must still fail the boot with an `AppConfigMissingError`
 * naming the specific absent key (`app.port`). Whole-file-absent coverage
 * trips on the first key (`app.hostname`), so without this case the
 * `app.port` entry in `REQUIRED_APP_CONFIG_KEYS` would be unguarded.
 *
 * `requireApplicationConfig()` runs before every other config-file check
 * and before module discovery, so `config/app.ts` + `env.schema.ts` is all
 * this fixture needs to reach and exercise that branch.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "AppMissingPortFixture"),
    environment: env<ApplicationEnvironment>("APP_ENV", "development"),
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    // port: deliberately absent — see the note above.
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
