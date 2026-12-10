import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { DatabaseShutdownReport } from "@voltis/modules/Database/Types/DatabaseShutdownReport";
import type { SpinnerHandle } from "@voltis/modules/Console/Io/Spinner";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { ShutdownObserver } from "@voltis/modules/System/Shutdown/ShutdownObserver";
import type { ShutdownReport, ShutdownStepRecord } from "@voltis/modules/System/Shutdown/ShutdownReport";

/**
 * Renders graceful-shutdown progress to the terminal — the observer the
 * `serve` command attaches via `application.onShutdownProgress(...)`. It
 * is presentation only, built entirely on `ConsoleIo` verbs, so it
 * inherits the console's verbosity gating (silent happy path under
 * `--quiet`; failures still emit on stderr) and the spinner's plain-line
 * degradation in non-TTY and production-bundle contexts.
 *
 * The operator sees, on a typical Ctrl+C with work in flight:
 *
 *     Shutting down — press Ctrl+C again to force quit
 *     ⠙ Draining HTTP requests — 3 in flight…
 *     ✔ HTTP drained (412ms)
 *     ✔ Shutdown callbacks complete (2ms)
 *     ✔ Database drained (3ms) — 1 pool(s)
 *     ✔ Modules stopped (5ms)
 *     ✔ Shutdown complete in 0.5s
 *
 * The database line appears only when a pool was actually drained —
 * an app without a configured (or ever-used) database keeps the
 * shorter script.
 *
 * The logger keeps narrating in parallel on the console transport — log
 * lines carry the channel-stamped record, these lines carry the
 * operator-only extras (the force-quit hint, live drain counts).
 *
 * Never calls `log()` — by the `logger-close` step the logger is being
 * torn down, and `ConsoleIo` writes straight to the streams.
 */
export class ShutdownConsoleReporter implements ShutdownObserver
{
    public static readonly displayName: string = "ShutdownConsoleReporter";

    private readonly io: ConsoleIo;
    private readonly readDatabaseShutdownReport: () => DatabaseShutdownReport | null;
    private spinnerHandle: SpinnerHandle | null = null;
    private spinnerRequested: boolean = false;
    private drainEnded: boolean = false;
    private maxPendingSeen: number = 0;
    private userlandHooksDurationMs: number = 0;

    public constructor(io: ConsoleIo, readDatabaseShutdownReport: () => DatabaseShutdownReport | null)
    {
        this.io = io;
        this.readDatabaseShutdownReport = readDatabaseShutdownReport;
    }

    public shutdownStarted(): void
    {
        this.io.newline();
        this.io.comment("  Shutting down — press Ctrl+C again to force quit");
    }

    public drainProgress(pendingRequests: number): void
    {
        if (this.drainEnded === true || pendingRequests === 0)
        {
            return;
        }

        this.maxPendingSeen = Math.max(this.maxPendingSeen, pendingRequests);
        const spinnerText = `Draining HTTP requests — ${pendingRequests} in flight…`;

        if (this.spinnerHandle !== null)
        {
            this.spinnerHandle.update(spinnerText);
            return;
        }

        if (this.spinnerRequested === false && this.io.isQuiet() === false)
        {
            this.spinnerRequested = true;

            // io.spinner() is async (lazy library import) while this
            // observer is synchronous — adopt the handle when it arrives,
            // and stop it immediately if the drain has already ended.
            void this.io.spinner(spinnerText).then((handle) =>
            {
                if (this.drainEnded === true)
                {
                    handle.stop();
                    return;
                }

                this.spinnerHandle = handle;
            }).catch((spinnerError: unknown) =>
            {
                // Genuinely unexpected — spinner degradation (non-TTY,
                // no-ansi, missing library) resolves a plain handle rather
                // than rejecting. The logger is mid-teardown by now, so
                // ConsoleIo is the only reporting channel left; the drain
                // keeps narrating through plain lines either way.
                this.io.comment(
                    `  Progress spinner unavailable — continuing with plain output. (${ThrownValueDescriber.textOf(spinnerError)})`
                );
            });
        }
    }

    public stepFinished(record: ShutdownStepRecord): void
    {
        switch (record.step)
        {
            case "http-drain":
                this.finishDrainOutput(record);
                return;
            case "app-callbacks":
                this.printStepLine(record, `Shutdown callbacks complete (${this.formatDuration(record.durationMs)})`);
                return;
            case "userland-module-hooks":
                // Folded into one "Modules stopped" line with the framework
                // pass — two ticks for one concept would be noise.
                this.userlandHooksDurationMs = record.durationMs;
                this.warnOnFailure(record);
                return;
            case "framework-module-hooks":
                this.printDatabaseDrainLine();
                this.printStepLine(
                    record,
                    `Modules stopped (${this.formatDuration(record.durationMs + this.userlandHooksDurationMs)})`
                );
                return;
            case "container-dispose":
            case "logger-close":
                // Plumbing detail at Normal verbosity — folded into the
                // final summary; shown individually with -v.
                this.io.comment(
                    `  ${record.step} ${record.outcome} (${this.formatDuration(record.durationMs)})`,
                    { verbosity: Verbosity.Verbose }
                );
                this.warnOnFailure(record);
                return;
            default:
                // A step this reporter has no bespoke rendering for — a
                // future coordinator step, or a record from a newer
                // framework — still reaches the operator as a generic line
                // rather than vanishing from the narrative. Failures warn
                // on stderr through the same path as every named step.
                this.printStepLine(
                    record,
                    `${String(record.step)} complete (${this.formatDuration(record.durationMs)})`
                );
                return;
        }
    }

    public shutdownFinished(report: ShutdownReport): void
    {
        this.endSpinner();

        if (report.outcome === "clean")
        {
            this.io.success(`Shutdown complete in ${this.formatDuration(report.durationMs)}`);
            return;
        }

        if (report.outcome === "timed-out")
        {
            const timedOut = report.timedOut;
            // The detail can be a userland-authored module name — sanitised
            // at the echo boundary so a crafted name cannot smuggle
            // terminal escape sequences into the summary line.
            const describedStep = timedOut === undefined
                ? "an unknown step"
                : timedOut.detail === null
                    ? `'${timedOut.step}'`
                    : `'${timedOut.step}' (${this.io.sanitise(timedOut.detail)})`;
            const budget = timedOut === undefined ? report.durationMs : timedOut.timeoutMs;

            this.io.error(
                `${this.io.failureGlyph()}Shutdown timed out after ${this.formatDuration(budget)} during ${describedStep} — forcing exit`
            );
            return;
        }

        this.io.error(
            `${this.io.failureGlyph()}Shutdown completed with failures in ${this.formatDuration(report.durationMs)} — exiting with code 1 (see logs)`
        );
    }

    public forcedExit(signalName: string): void
    {
        this.endSpinner();
        this.io.error(`Force quit — second ${signalName} received during shutdown; exiting immediately.`);
    }

    public forcedExitAfterFatalFailure(): void
    {
        this.endSpinner();
        this.io.error("Force quit — a second fatal failure during shutdown; exiting immediately (see logs).");
    }

    private finishDrainOutput(record: ShutdownStepRecord): void
    {
        this.drainEnded = true;
        this.endSpinner();

        if (record.outcome === "skipped")
        {
            return;
        }

        if (record.outcome === "failed")
        {
            this.warnOnFailure(record);
            return;
        }

        const inFlightSuffix = this.maxPendingSeen > 0
            ? ` — ${this.maxPendingSeen} request(s) were in flight`
            : "";

        this.io.success(`HTTP drained (${this.formatDuration(record.durationMs)})${inFlightSuffix}`);
    }

    /**
     * The database's own tick in the narrative. The drain runs inside
     * the framework-module-hooks step, so that step's completion is the
     * first moment the manager's report is guaranteed recorded — the
     * line prints just above "Modules stopped", where it sits in the
     * true timeline. Silent when no report exists (the hooks never ran)
     * and when no pool was ever instantiated: this line reports
     * teardown work performed, while the startup box already tells the
     * configuration story. Every value is a framework-owned counter, so
     * nothing here crosses the sanitise boundary.
     */
    private printDatabaseDrainLine(): void
    {
        const report = this.readDatabaseShutdownReport();

        if (report === null || report.drainedPoolCount === 0)
        {
            return;
        }

        const forceClosedSuffix = report.forceClosedCount > 0
            ? `, ${report.forceClosedCount} in-use connection(s) force-closed`
            : "";
        const rejectedWaitersSuffix = report.rejectedWaiterCount > 0
            ? `, ${report.rejectedWaiterCount} waiting caller(s) rejected`
            : "";

        this.io.success(
            `Database drained (${this.formatDuration(report.durationMs)}) — `
            + `${report.drainedPoolCount} pool(s)${forceClosedSuffix}${rejectedWaitersSuffix}`
        );
    }

    private printStepLine(record: ShutdownStepRecord, completedMessage: string): void
    {
        if (record.outcome === "skipped")
        {
            return;
        }

        if (record.outcome === "failed")
        {
            this.warnOnFailure(record);
            return;
        }

        this.io.success(completedMessage);
    }

    private warnOnFailure(record: ShutdownStepRecord): void
    {
        if (record.outcome !== "failed")
        {
            return;
        }

        // The detail can be a userland-authored module name — sanitised at
        // the echo boundary so a crafted name cannot smuggle terminal
        // escape sequences into the warning line.
        const detailSuffix = record.detail === null ? "" : ` (${this.io.sanitise(record.detail)})`;
        this.io.warn(`${this.io.warningGlyph()}Shutdown step '${record.step}'${detailSuffix} failed — continuing (details in the log)`);
    }

    private endSpinner(): void
    {
        this.drainEnded = true;

        if (this.spinnerHandle !== null)
        {
            this.spinnerHandle.stop();
            this.spinnerHandle = null;
        }
    }

    private formatDuration(durationMs: number): string
    {
        if (durationMs < 1000)
        {
            return `${Math.round(durationMs)}ms`;
        }

        return `${(durationMs / 1000).toFixed(1)}s`;
    }
}
