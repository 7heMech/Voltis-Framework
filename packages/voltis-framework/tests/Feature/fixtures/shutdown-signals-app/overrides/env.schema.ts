// Composed over `minimal-app` as `env.schema.ts` (the base carries none).
import { defineEnvSchema } from "#voltis/modules/Config/Env/EnvSchema";

// Every setting the signal-shutdown feature tests turn is declared here so the
// spawning test can set it in the child process's environment. `env()` only
// ever reads the validated tree, so an undeclared variable would be silently
// invisible to `config/app.ts`.
export const envSchema = defineEnvSchema({
    APP_HOSTNAME: { type: "string", default: "127.0.0.1" },
    // Port 0 lets the OS assign a free port; the test learns the real one by
    // parsing the "HTTP server started on <host>:<port>" readiness line.
    APP_PORT: { type: "number", default: 0 },
    APP_SHUTDOWN_TIMEOUT_MS: { type: "number", default: 30_000 },
    APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS: { type: "number", default: 10_000 },
    // Fixture-only switch: when true the app registers an `onShutdown`
    // callback that never resolves, so the shutdown watchdog is the only
    // thing that can end the process.
    SHUTDOWN_FIXTURE_HANG_CALLBACK: { type: "boolean", default: false },
    SHUTDOWN_FIXTURE_ATTACH_OBSERVER: { type: "boolean", default: false },
    SHUTDOWN_FIXTURE_OBSERVER_THROWS: { type: "boolean", default: false },
    // Fixture-only switch: when true `main.ts` starts a programmatic
    // `application.shutdown()` right after `run()`, so a test can land a
    // signal in the middle of a sequence no signal started.
    SHUTDOWN_FIXTURE_PROGRAMMATIC_SHUTDOWN: { type: "boolean", default: false },
    // Registers a shutdown callback that resolves after this many
    // milliseconds (0 registers none) — holds the sequence open long
    // enough for a test to signal into it deterministically.
    SHUTDOWN_FIXTURE_SLOW_CALLBACK_MS: { type: "number", default: 0 },
});
