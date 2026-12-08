// Composed over `minimal-app` as `config/app.ts`.
import { env } from "@voltis/modules/Config/Helpers/env";

/**
 * App config for the signal-driven shutdown feature tests. Everything the
 * spawning test needs to vary is env-driven (see `env.schema.ts`); the fixed
 * test key is deterministic across runs and harmless because the fixture is
 * never used outside the test suite.
 */
export const appConfig = {
    name: "ShutdownSignalsFixtureApp",
    url: "http://127.0.0.1",
    hostname: env<string>("APP_HOSTNAME", "127.0.0.1"),
    port: env<number>("APP_PORT", 0),
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    shutdown: {
        timeoutMs: env<number>("APP_SHUTDOWN_TIMEOUT_MS", 30_000),
        httpDrainTimeoutMs: env<number>("APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS", 10_000),
    },
    /**
     * Read by `main.ts` to decide whether to register a shutdown callback
     * that never resolves — the hung-step case the watchdog must catch.
     */
    hangShutdownCallback: env<boolean>("SHUTDOWN_FIXTURE_HANG_CALLBACK", false),
    /**
     * Attaches a progress observer, so the forced-exit announcement takes its
     * OBSERVER branch instead of the no-observer stderr fallback. This is the
     * shape a real `voltis serve` runs in, where the console reporter is
     * attached and the framework's own fallback line is suppressed.
     */
    attachShutdownObserver: env<boolean>("SHUTDOWN_FIXTURE_ATTACH_OBSERVER", false),
    /**
     * Makes that observer throw from `forcedExit`, exercising the guard that
     * must report the failure without preventing the exit.
     */
    observerThrowsOnForcedExit: env<boolean>("SHUTDOWN_FIXTURE_OBSERVER_THROWS", false),
    /**
     * Read by `main.ts` to start a programmatic shutdown right after
     * `run()`, so a signal can arrive while a sequence no signal started
     * is mid-flight.
     */
    programmaticShutdown: env<boolean>("SHUTDOWN_FIXTURE_PROGRAMMATIC_SHUTDOWN", false),
    /**
     * A shutdown callback that resolves after this many milliseconds (0
     * registers none) — holds the sequence open long enough to signal into.
     */
    slowShutdownCallbackMs: env<number>("SHUTDOWN_FIXTURE_SLOW_CALLBACK_MS", 0),
};
