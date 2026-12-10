import type { ShutdownReport, ShutdownStepName, ShutdownStepRecord } from "@voltis/modules/System/Shutdown/ShutdownReport";

/**
 * Live progress feed for one graceful-shutdown run, registered via
 * `app.onShutdownProgress(...)`. The console `serve` command attaches a
 * reporter here so the operator watches the sequence in the terminal;
 * embedders can attach their own. With no observer attached the sequence
 * is narrated by the logger alone — observers are additive presentation,
 * never load-bearing.
 *
 * Contract for implementors:
 *
 *   - Every method is fire-and-forget and called synchronously on the
 *     shutdown path. The coordinator guards each call, so a throwing
 *     observer cannot break shutdown — but it will be silently ignored.
 *   - After `stepStarted("logger-close")` the logger is being torn down:
 *     observers must not `log()` from that point on (write to the terminal
 *     or stderr instead).
 *   - `forcedExit` fires on a second termination signal during an active
 *     shutdown, immediately before `process.exit(1)` — only synchronous
 *     output (e.g. a direct stderr write) survives it. The same holds for
 *     `forcedExitAfterFatalFailure`.
 */
export interface ShutdownObserver
{
    /** The sequence has begun (signal-triggered or programmatic). */
    shutdownStarted(): void;

    /**
     * Optional — a step is beginning. Most observers only need the
     * finished records (which carry outcome and duration); implement this
     * when live "step in progress" output or event-order assertions need
     * the leading edge too.
     */
    stepStarted?(step: ShutdownStepName): void;

    /**
     * The HTTP drain's live in-flight request count, emitted on each poll
     * tick while the drain waits — drives progress output.
     */
    drainProgress(pendingRequests: number): void;

    stepFinished(record: ShutdownStepRecord): void;

    /**
     * The sequence finished — cleanly, with a recorded failure, or cut
     * short by the watchdog (see `report.outcome`). Always the last
     * ordinary notification of a run.
     */
    shutdownFinished(report: ShutdownReport): void;

    forcedExit(signalName: string): void;

    /**
     * Optional — a second fatal failure arrived during the shutdown the
     * first one started, and the process exits immediately after this
     * call. The failure itself is already in the log.
     */
    forcedExitAfterFatalFailure?(): void;
}
