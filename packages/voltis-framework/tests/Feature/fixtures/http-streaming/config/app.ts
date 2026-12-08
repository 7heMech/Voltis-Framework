import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * App config for the streaming feature fixture, which boots a real server and
 * drives the assembled streaming surface (chunked bodies, SSE, disconnect
 * propagation) over a real socket. `app.hostname` / `app.port` are required by
 * Application.boot() (it binds the server from them and fails loud if they are
 * absent); port 0 asks the OS for an ephemeral port so parallel test runs never
 * collide. `app.key` / `app.previousKeys` wire the Encryption module, which the
 * full boot requires even though this fixture never touches crypto.
 */
export const appConfig = {
    name: env<string>("APP_NAME", "StreamingFixtureApp"),
    // Required at boot — HttpFrameworkModule validates app.url (present + format).
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: env<string>("APP_KEY", "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="),
    previousKeys: env<string>("APP_PREVIOUS_KEYS", ""),
};
