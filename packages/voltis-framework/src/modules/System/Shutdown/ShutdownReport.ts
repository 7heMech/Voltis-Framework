/**
 * The typed record of one graceful-shutdown run — what `app.shutdown()`
 * resolves with, and what observers receive when the sequence finishes.
 * Value types only; the workflow lives in `ShutdownCoordinator`.
 */

/**
 * The coordinator's phases, in execution order. Step names are stable
 * string literals (never derived from class names) so reports and logs
 * survive minification unchanged.
 */
export type ShutdownStepName =
    | "http-drain"
    | "app-callbacks"
    | "userland-module-hooks"
    | "framework-module-hooks"
    | "container-dispose"
    | "logger-close";

export type ShutdownStepOutcome = "completed" | "failed" | "skipped";

export type ShutdownStepRecord = {
    readonly step: ShutdownStepName;
    /**
     * The finer-grained unit the step was working on when it finished or
     * failed — a module hook's name, a callback's position — or `null`
     * where the step has no sub-units.
     */
    readonly detail: string | null;
    readonly outcome: ShutdownStepOutcome;
    readonly durationMs: number;
    /** Present only on a failed step: the error that failed it. */
    readonly error?: unknown;
};

export type ShutdownOutcome = "clean" | "failed" | "timed-out";

export type ShutdownReport = {
    readonly outcome: ShutdownOutcome;
    readonly durationMs: number;
    /**
     * One record per step that ran (or was skipped). On a timed-out run
     * this holds only the steps that finished before the watchdog fired —
     * the hung step is named on {@link timedOut} and on the accompanying
     * `ShutdownTimedOutError`.
     */
    readonly steps: readonly ShutdownStepRecord[];
    /**
     * Present only when `outcome` is `"timed-out"`: the step (and hook)
     * still in flight when the watchdog fired, and the budget it blew.
     */
    readonly timedOut?: {
        readonly step: ShutdownStepName;
        readonly detail: string | null;
        readonly timeoutMs: number;
    };
};

/**
 * A one-off cleanup callback registered via `app.onShutdown(...)` — run in
 * registration order after the HTTP drain, before module hooks.
 */
export type ShutdownCallback = () => void | Promise<void>;

/**
 * One module `shutdown()` hook failure, collected by the reverse-order
 * teardown passes — hooks continue past failures so one bad module cannot
 * leave the rest un-torn-down.
 */
export type ModuleShutdownFailure = {
    readonly moduleName: string;
    readonly error: unknown;
};
