/**
 * The optional `shutdown` block of `config/app.ts` — read as
 * `app.shutdown.*`. This is a type home, NOT a new config file or
 * namespace: it nests under the already-required `config/app.ts` exactly
 * as `http.streaming` nests under `config/http.ts`, so graceful-shutdown
 * tuning introduces no new required boot file. Absent keys fall back to
 * the framework defaults below; present but malformed values fail the
 * boot with `InvalidShutdownTimeoutError`.
 */
export type AppShutdownConfigShape = {
    /**
     * The HTTP drain window: how long in-flight HTTP requests get to
     * finish once shutdown begins, in milliseconds, before the drain
     * terminates them. One SHARED window for all in-flight requests
     * collectively — never a per-request allowance. `0` skips the window
     * entirely — refuse new work and abort in-flight requests
     * immediately. Default 10000.
     */
    readonly httpDrainTimeoutMs?: number;

    /**
     * The overall ceiling for the whole shutdown sequence, in milliseconds
     * — the tunable force-exit budget. When it expires, the watchdog names
     * the step still in flight, the logger is flushed best-effort, and the
     * process exits with code 1 (embedded callers get a typed rejection
     * instead). Default 30000, matching the grace window production
     * orchestrators commonly grant before force-killing — keep your
     * orchestrator's grace period ABOVE this value so the framework, not a
     * forced SIGKILL, ends the process.
     */
    readonly timeoutMs?: number;
};

/**
 * The fully-resolved shutdown timings — every value concrete, defaults
 * already applied. Resolved once by `Application.boot()` and handed to the
 * shutdown coordinator; the HTTP drain value is threaded on to the HTTP
 * server at stop time.
 */
export type ResolvedShutdownConfig = {
    readonly httpDrainTimeoutMs: number;
    readonly timeoutMs: number;
};

/**
 * Default HTTP drain window — one shared budget for ALL in-flight
 * requests to finish, generous enough for slow-but-live requests and
 * uploads while leaving the bulk of the overall ceiling for module hooks
 * (a future database pool drain) and the logger flush.
 */
export const DEFAULT_HTTP_DRAIN_TIMEOUT_MS: number = 10_000;

/**
 * Default overall shutdown ceiling — 30s, matching the grace window
 * production orchestrators commonly grant a process to exit on its own
 * before force-killing it with SIGKILL.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS: number = 30_000;

/**
 * The largest overall shutdown ceiling the watchdog can actually honour:
 * 2^31 - 1 ms (~24.9 days), the 32-bit limit of `setTimeout`. This is a
 * mechanical bound, not a taste cap — a larger delay is silently clamped
 * by the runtime to 1ms, which would fire the watchdog immediately and
 * report EVERY shutdown as timed out. Rejecting it at boot turns a
 * baffling runtime failure into a clear config error.
 *
 * `httpDrainTimeoutMs` needs no equivalent bound: it is compared against
 * a deadline rather than armed as one timer (its polling waits are capped
 * at the poll interval), and the overall ceiling bounds it regardless.
 */
export const MAXIMUM_SHUTDOWN_TIMEOUT_MS: number = 2_147_483_647;
