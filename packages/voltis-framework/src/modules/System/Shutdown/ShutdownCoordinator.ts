import type { Logger } from "#voltis/modules/Logging/Logger";
import type { ResolvedShutdownConfig } from "#voltis/modules/System/Config/ShutdownConfig";
import type { ShutdownBudget } from "#voltis/modules/System/Shutdown/ShutdownBudget";
import type { ShutdownObserver } from "#voltis/modules/System/Shutdown/ShutdownObserver";
import type {
    ModuleShutdownFailure,
    ShutdownCallback,
    ShutdownOutcome,
    ShutdownReport,
    ShutdownStepName,
    ShutdownStepRecord,
} from "#voltis/modules/System/Shutdown/ShutdownReport";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { LastResortErrorWriter } from "#voltis/modules/Logging/LastResortErrorWriter";
import { ShutdownStepFailedError } from "#voltis/modules/System/Shutdown/ShutdownStepFailedError";
import { ShutdownTimedOutError } from "#voltis/modules/System/Shutdown/ShutdownTimedOutError";
import type { SystemKernel } from "#voltis/modules/System/SystemKernel";

export type ShutdownCoordinatorOptions = {
    /** `null` when the application never booted — kernel steps are skipped. */
    readonly kernel: SystemKernel | null;
    readonly logger: Logger;
    readonly shutdownCallbacks: readonly ShutdownCallback[];
    readonly timings: ResolvedShutdownConfig;
    readonly observers: readonly ShutdownObserver[];
    /** Flips `Application.running` false once the HTTP drain completes. */
    readonly markHttpStopped: () => void;
    /**
     * Whether this sequence is stopping an application that was actually
     * serving (`Application.run()` bound the listener). Decides the
     * announcement's log level — see {@link ShutdownCoordinator.run}.
     */
    readonly isStoppingLiveServer: boolean;
};

/**
 * What a step's worker explicitly reports back to
 * {@link ShutdownCoordinator.runStep}: completed, skipped (its subsystem
 * never existed), or the first failure of a continue-on-error pass. Every
 * worker returns one of the three — completion is stated, never implied.
 * A thrown error is equivalent to a failure result; workers with internal
 * iteration prefer the result form so their pass completes.
 */
type StepWorkResult =
    | { readonly outcome: "completed" }
    | { readonly outcome: "skipped" }
    | { readonly outcome: "failed"; readonly error: unknown; readonly detail: string | null };

/**
 * Owns the graceful-shutdown workflow `Application.shutdown()` delegates
 * to. One coordinator runs one sequence, in this fixed order:
 *
 *   1. `http-drain` — stop the listener and drain in-flight requests
 *      (stream-aware, bounded by `httpDrainTimeoutMs`).
 *   2. `app-callbacks` — `app.onShutdown(...)` callbacks, registration
 *      order. Deliberately BEFORE module hooks: boot ran framework →
 *      userland → app-runtime, so teardown mirrors it — app-level cleanup
 *      may still use everything modules are about to tear down (a callback
 *      flushing work needs the database pool a future
 *      `DatabaseFrameworkModule.shutdown()` will close).
 *   3. `userland-module-hooks` — `Module.shutdown()` in REVERSE
 *      registration order (dependents before dependencies).
 *   4. `framework-module-hooks` — `FrameworkModule.shutdown()` in reverse
 *      registration order, after userland so app modules can still use
 *      framework services during their own teardown.
 *   5. `container-dispose` — release the container's held instances.
 *   6. `logger-close` — flush and close the logger, always LAST so every
 *      earlier step could log. The logger's lifecycle is owned here, never
 *      by the Logging module's hook: "last among module hooks" is not
 *      "last overall".
 *
 * Failure semantics: every step always runs (best-effort teardown — one
 * bad hook must not leave pools open); the first failure is carried into a
 * {@link ShutdownStepFailedError} thrown after the sequence completes.
 * The whole run races an overall watchdog (`timeoutMs`): on expiry the
 * step (and hook) still in flight is named on a
 * {@link ShutdownTimedOutError}, the logger is flushed best-effort so the
 * diagnosis reaches disk, and the hung promise is left dangling — a hung
 * step cannot be cancelled, only abandoned.
 */
export class ShutdownCoordinator
{
    public static readonly displayName: string = "ShutdownCoordinator";

    // How long the fired watchdog still gives the logger to flush the
    // timed-out diagnosis before the error is thrown.
    private static readonly WATCHDOG_LOGGER_GRACE_MS: number = 1_000;

    private readonly kernel: SystemKernel | null;
    private readonly logger: Logger;
    private readonly shutdownCallbacks: readonly ShutdownCallback[];
    private readonly timings: ResolvedShutdownConfig;
    private readonly observers: readonly ShutdownObserver[];
    private readonly markHttpStopped: () => void;
    private readonly isStoppingLiveServer: boolean;

    private readonly stepRecords: ShutdownStepRecord[] = [];
    // The step (and finer-grained unit) the sequence is currently inside —
    // what the watchdog names when it fires. Null only until the first
    // step's entry assigns it, which happens synchronously before the
    // watchdog timer is even armed; overwritten (never cleared) at each
    // later entry so a timeout always has a truthful last known position.
    private currentStep: ShutdownStepName | null = null;
    private currentDetail: string | null = null;
    private firstFailure: { step: ShutdownStepName; detail: string | null; error: unknown } | null = null;
    // Set once the watchdog has concluded the run: the abandoned sequence
    // keeps tearing down in the background (good for embedded callers) but
    // must not keep narrating to observers that already saw the ending.
    private observersMuted: boolean = false;

    public constructor(options: ShutdownCoordinatorOptions)
    {
        this.kernel = options.kernel;
        this.logger = options.logger;
        this.shutdownCallbacks = options.shutdownCallbacks;
        this.timings = options.timings;
        this.observers = options.observers;
        this.markHttpStopped = options.markHttpStopped;
        this.isStoppingLiveServer = options.isStoppingLiveServer;
    }

    public async run(): Promise<ShutdownReport>
    {
        const startedAt = performance.now();

        this.notifyObservers((observer) => observer.shutdownStarted());

        // Stopping a LIVE server announces at warn — an operationally
        // significant event that belongs in warn-filtered production logs.
        // A process that never served (a one-shot console command's
        // teardown, an in-process caller closing up) announces at info:
        // that teardown is routine housekeeping, and the console channel's
        // one-shot WARN floor keeps the line off command output. Failures
        // in the sequence itself log at error regardless.
        if (this.isStoppingLiveServer)
        {
            this.logger.channel("Application").warn("Application shutting down...");
        }
        else
        {
            this.logger.channel("Application").info("Application shutting down...");
        }

        // The budget hands module hooks a live read of what is left of
        // the watchdog's window, so a hook that waits (the database
        // drain grace) can size its wait to fit instead of blowing the
        // ceiling it cannot see.
        const shutdownBudget: ShutdownBudget = {
            remainingMs: (): number => Math.max(0, this.timings.timeoutMs - (performance.now() - startedAt)),
        };

        const raceOutcome = await this.raceAgainstWatchdog(this.runSequence(shutdownBudget));

        if (raceOutcome === "timed-out")
        {
            return await this.concludeTimedOut(startedAt);
        }

        return this.concludeSettled(startedAt);
    }

    private async runSequence(shutdownBudget: ShutdownBudget): Promise<void>
    {
        await this.runStep("http-drain", () => this.drainHttp());
        await this.runStep("app-callbacks", () => this.runShutdownCallbacks());
        // A queue worker drains before this sequence starts: queue:work
        // returns once its running job has settled, and only then does the
        // command line shut down, so no step here waits on jobs.
        await this.runStep("userland-module-hooks", () => this.runUserlandModuleHooks());
        await this.runStep("framework-module-hooks", () => this.runFrameworkModuleHooks(shutdownBudget));
        await this.runStep("container-dispose", () => this.disposeContainer());
        await this.runStep("logger-close", () => this.closeLogger());
    }

    private async runStep(step: ShutdownStepName, work: () => Promise<StepWorkResult>): Promise<void>
    {
        this.currentStep = step;
        this.currentDetail = null;
        this.notifyObservers((observer) => observer.stepStarted?.(step));

        const stepStartedAt = performance.now();
        let record: ShutdownStepRecord;

        try
        {
            const result = await work();
            const durationMs = performance.now() - stepStartedAt;

            if (result.outcome === "skipped")
            {
                record = { step: step, detail: null, outcome: "skipped", durationMs: durationMs };
            }
            else if (result.outcome === "failed")
            {
                record = {
                    step: step,
                    detail: result.detail,
                    outcome: "failed",
                    durationMs: durationMs,
                    error: result.error,
                };
                this.noteFailure(step, result.detail, result.error);
            }
            else
            {
                record = { step: step, detail: null, outcome: "completed", durationMs: durationMs };

                if (step !== "logger-close")
                {
                    this.logger.channel("Application").debug(
                        `Shutdown step '${step}' completed in ${Math.round(durationMs)}ms.`
                    );
                }
            }
        }
        catch (error)
        {
            const durationMs = performance.now() - stepStartedAt;
            record = {
                step: step,
                detail: this.currentDetail,
                outcome: "failed",
                durationMs: durationMs,
                error: error,
            };
            this.noteFailure(step, this.currentDetail, error);

            if (step !== "logger-close")
            {
                this.logger.channel("Application").error(
                    `Shutdown step '${step}' failed — continuing with the remaining steps.`,
                    { error: ThrownValueDescriber.messageOf(error) }
                );
            }
        }

        this.currentDetail = null;
        this.stepRecords.push(record);
        this.notifyObservers((observer) => observer.stepFinished(record));
    }

    private async drainHttp(): Promise<StepWorkResult>
    {
        if (this.kernel === null)
        {
            return { outcome: "skipped" };
        }

        try
        {
            await this.kernel.stop({
                httpDrainTimeoutMs: this.timings.httpDrainTimeoutMs,
                onDrainProgress: (pendingRequests: number) =>
                {
                    this.notifyObservers((observer) => observer.drainProgress(pendingRequests));
                },
            });
        }
        finally
        {
            // Flips even when the drain step fails: the server's own
            // teardown is failure-safe (the listener is released either
            // way), so leaving `running` true would report a listener
            // that no longer exists.
            this.markHttpStopped();
        }

        return { outcome: "completed" };
    }

    private async runShutdownCallbacks(): Promise<StepWorkResult>
    {
        let firstCallbackFailure: { readonly error: unknown; readonly detail: string | null } | null = null;

        for (const [index, callback] of this.shutdownCallbacks.entries())
        {
            const callbackLabel = `callback #${index + 1}`;
            this.currentDetail = callbackLabel;

            try
            {
                await callback();
            }
            catch (error)
            {
                this.logger.channel("Application").error(
                    `Shutdown ${callbackLabel} failed — continuing with the remaining callbacks.`,
                    { error: ThrownValueDescriber.messageOf(error) }
                );

                if (firstCallbackFailure === null)
                {
                    firstCallbackFailure = { error: error, detail: callbackLabel };
                }
            }
        }

        this.currentDetail = null;

        if (firstCallbackFailure !== null)
        {
            return { outcome: "failed", error: firstCallbackFailure.error, detail: firstCallbackFailure.detail };
        }

        return { outcome: "completed" };
    }

    private async runUserlandModuleHooks(): Promise<StepWorkResult>
    {
        if (this.kernel === null)
        {
            return { outcome: "skipped" };
        }

        const failures = await this.kernel.shutdownUserlandModules((moduleName) =>
        {
            this.currentDetail = moduleName;
        });

        return this.concludeModuleHookPass("Userland", failures);
    }

    private async runFrameworkModuleHooks(shutdownBudget: ShutdownBudget): Promise<StepWorkResult>
    {
        if (this.kernel === null)
        {
            return { outcome: "skipped" };
        }

        const failures = await this.kernel.shutdownFrameworkModules((moduleName) =>
        {
            this.currentDetail = moduleName;
        }, shutdownBudget);

        return this.concludeModuleHookPass("Framework", failures);
    }

    private concludeModuleHookPass(
        tier: string,
        failures: readonly ModuleShutdownFailure[]
    ): StepWorkResult
    {
        this.currentDetail = null;

        for (const failure of failures)
        {
            this.logger.channel("Application").error(
                `${tier} module shutdown hook '${failure.moduleName}' failed — its teardown may be incomplete.`,
                { error: ThrownValueDescriber.messageOf(failure.error) }
            );
        }

        const firstHookFailure = failures[0];

        if (firstHookFailure !== undefined)
        {
            return { outcome: "failed", error: firstHookFailure.error, detail: firstHookFailure.moduleName };
        }

        return { outcome: "completed" };
    }

    private async disposeContainer(): Promise<StepWorkResult>
    {
        if (this.kernel === null)
        {
            return { outcome: "skipped" };
        }

        this.kernel.container.dispose();
        return { outcome: "completed" };
    }

    private async closeLogger(): Promise<StepWorkResult>
    {
        // The last line the file transports can carry — the run's exact
        // total duration is only known after this step, so observers
        // report the final figure instead.
        this.logger.channel("Application").info("Graceful shutdown steps complete — closing the logger.");
        await this.logger.close();
        return { outcome: "completed" };
    }

    private async raceAgainstWatchdog(sequence: Promise<void>): Promise<"settled" | "timed-out">
    {
        let watchdogTimer: ReturnType<typeof setTimeout> | null = null;

        try
        {
            return await Promise.race([
                sequence.then(() => "settled" as const),
                new Promise<"timed-out">((resolve) =>
                {
                    watchdogTimer = setTimeout(() => resolve("timed-out"), this.timings.timeoutMs);
                }),
            ]);
        }
        finally
        {
            // Always cleared so an embedded shutdown never pins the event
            // loop on a stale watchdog after the sequence settles.
            if (watchdogTimer !== null)
            {
                clearTimeout(watchdogTimer);
            }
        }
    }

    private async concludeTimedOut(startedAt: number): Promise<never>
    {
        // The first step assigns currentStep synchronously before the
        // watchdog timer is armed, so the fallback is unreachable by
        // construction — it exists only to keep the field honestly
        // nullable until first use.
        const stepInFlight = this.currentStep ?? "http-drain";
        const stepDetail = this.currentDetail;
        const partialReport: ShutdownReport = {
            ...this.buildReport("timed-out", startedAt),
            timedOut: {
                step: stepInFlight,
                detail: stepDetail,
                timeoutMs: this.timings.timeoutMs,
            },
        };
        const timedOutError = new ShutdownTimedOutError(
            stepInFlight,
            stepDetail,
            this.timings.timeoutMs,
            partialReport
        );

        // Diagnose to the log first, and deliver the ending to observers
        // BEFORE the logger grace below: the abandoned sequence is still
        // running, and a step that happens to finish during that wait must
        // not narrate after the run has been declared over.
        this.logger.channel("Application").error(timedOutError.message);
        this.notifyObservers((observer) => observer.shutdownFinished(partialReport));
        this.observersMuted = true;

        // Flush best-effort so the diagnosis reaches disk even though the
        // sequence never got to close the logger cleanly.
        await this.closeLoggerBestEffort();

        throw timedOutError;
    }

    private concludeSettled(startedAt: number): ShutdownReport
    {
        if (this.firstFailure !== null)
        {
            const report = this.buildReport("failed", startedAt);
            this.notifyObservers((observer) => observer.shutdownFinished(report));

            throw new ShutdownStepFailedError(
                this.firstFailure.step,
                this.firstFailure.detail,
                report,
                this.firstFailure.error
            );
        }

        const report = this.buildReport("clean", startedAt);
        this.notifyObservers((observer) => observer.shutdownFinished(report));
        return report;
    }

    private async closeLoggerBestEffort(): Promise<void>
    {
        let graceTimer: ReturnType<typeof setTimeout> | null = null;

        try
        {
            await Promise.race([
                this.logger.close().catch((loggerCloseError: unknown) =>
                {
                    // The logger is the thing that failed, so stderr is the
                    // only channel left to report it on.
                    LastResortErrorWriter.write(
                        "The logger failed to close during a timed-out shutdown",
                        loggerCloseError
                    );
                }),
                new Promise<void>((resolve) =>
                {
                    graceTimer = setTimeout(resolve, ShutdownCoordinator.WATCHDOG_LOGGER_GRACE_MS);
                }),
            ]);
        }
        finally
        {
            if (graceTimer !== null)
            {
                clearTimeout(graceTimer);
            }
        }
    }

    private buildReport(outcome: ShutdownOutcome, startedAt: number): ShutdownReport
    {
        return {
            outcome: outcome,
            durationMs: performance.now() - startedAt,
            steps: [...this.stepRecords],
        };
    }

    private noteFailure(step: ShutdownStepName, detail: string | null, error: unknown): void
    {
        if (this.firstFailure === null)
        {
            this.firstFailure = { step: step, detail: detail, error: error };
        }
    }

    private notifyObservers(notify: (observer: ShutdownObserver) => void): void
    {
        if (this.observersMuted === true)
        {
            return;
        }

        for (const observer of this.observers)
        {
            try
            {
                notify(observer);
            }
            catch (observerError)
            {
                // Observers are presentation only — a throwing one must
                // never be able to break the shutdown sequence itself.
                // Surface the failure on stderr directly: by the
                // logger-close step the logger cannot be relied on.
                LastResortErrorWriter.write("A shutdown observer failed while being notified", observerError);
            }
        }
    }
}
