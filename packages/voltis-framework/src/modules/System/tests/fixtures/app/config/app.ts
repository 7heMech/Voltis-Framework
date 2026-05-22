import { env } from "@voltis/modules/Config/Helpers/env";

// Minimal app config — the System fixture exercises Application.boot()
// and SystemKernel paths; only `app.key` and `app.previousKeys` are
// required for Encryption module wiring. The fixed test key here is
// deterministic across runs (so HKDF derivations are reproducible)
// and is harmless because the fixture isn't used in production.
export const appConfig = {
    name: env<string>("APP_NAME", "SystemFixtureApp"),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
