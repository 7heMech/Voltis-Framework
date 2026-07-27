import { env } from "@voltis/modules/Config/Helpers/env";

// App config for the graceful-drain feature fixture, which boots a real server
// and then shuts it down while traffic is still in flight. `app.hostname` /
// `app.port` are required by Application.boot(); port 0 asks the OS for an
// ephemeral port so parallel runs never collide. `app.key` / `app.previousKeys`
// wire the Encryption module, which the full boot requires even though this
// fixture never touches crypto.
//
// The `shutdown` block sets a generous SHARED drain window: every request this
// fixture serves finishes in well under a second, so a drain that runs anywhere
// near this budget has genuinely failed to end something. The budget-expiry
// scenario lives in the sibling `shutdown-app-short-drain` fixture instead — a
// config file is evaluated once per process, so one fixture cannot carry two
// different budgets.
export const appConfig = {
    name: env<string>("APP_NAME", "ShutdownDrainFixtureApp"),
    // Required at boot — HttpFrameworkModule validates app.url (present + format).
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
    shutdown: {
        httpDrainTimeoutMs: 5_000,
    },
};
