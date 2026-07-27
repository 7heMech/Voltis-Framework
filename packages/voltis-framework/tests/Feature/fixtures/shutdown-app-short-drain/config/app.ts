import { env } from "@voltis/modules/Config/Helpers/env";

// App config for the drain-budget-expiry scenario: identical to the sibling
// `shutdown-app` fixture except that `app.shutdown.httpDrainTimeoutMs` is a
// deliberately tiny SHARED window, so a request that refuses to unwind blows
// the budget within a fraction of a second instead of the 10s default.
//
// It is a separate fixture rather than an env override because a config file is
// evaluated once per process: the first boot's value would be reused by every
// later boot in the same test run, silently applying one budget everywhere.
export const appConfig = {
    name: env<string>("APP_NAME", "ShutdownShortDrainFixtureApp"),
    // Required at boot — HttpFrameworkModule validates app.url (present + format).
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
    shutdown: {
        httpDrainTimeoutMs: 250,
    },
};
