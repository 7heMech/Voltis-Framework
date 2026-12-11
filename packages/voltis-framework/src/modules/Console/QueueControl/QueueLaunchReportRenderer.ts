import type { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import type { QueueLaunchReport } from "#voltis/modules/Console/QueueControl/DetachedQueueLauncher";
import type { StatusFileStanding } from "#voltis/modules/Console/QueueControl/DetachedQueueStopper";
import type { QueueStartCheckReport } from "#voltis/modules/Console/QueueControl/QueueStartCheck";
import { LaunchFailureRenderer } from "#voltis/modules/Console/ServerControl/LaunchFailureRenderer";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";

/**
 * Turns a {@link QueueLaunchReport} into terminal output and an exit code,
 * shared by `queue:start` and `queue:restart` so both render a start the
 * same way. Error lines go through `io.error`, which always emits (even
 * under `--quiet`), so a failed start is never quiet.
 */
export class QueueLaunchReportRenderer
{
    public static readonly displayName: string = "QueueLaunchReportRenderer";

    private readonly failureRenderer: LaunchFailureRenderer;

    public constructor(private readonly io: ConsoleIo)
    {
        this.failureRenderer = new LaunchFailureRenderer(io);
    }

    /** `distRequested` says whether `--dist` chose the entry, which shapes the missing-entry guidance. */
    public render(report: QueueLaunchReport, distRequested: boolean): number
    {
        switch (report.outcome)
        {
            case "started":
                return this.renderStarted(report);
            case "already-running":
                this.io.error(`Queue workers are already running from this directory (supervisor pid ${report.pid}).`);
                this.io.commandHint(["bun voltis queue:status", "bun voltis queue:stop"], { lead: "Inspect or stop them with" });

                return ExitCode.Failure;
            case "entry-missing":
                return this.failureRenderer.renderEntryMissing(report.attemptedPath, distRequested);
            case "start-failed":
                this.renderStartFailed(report);

                return ExitCode.Failure;
            case "readiness-timed-out":
                return this.renderReadinessTimedOut(report);
        }
    }

    private renderStarted(report: Extract<QueueLaunchReport, { outcome: "started" }>): number
    {
        this.io.newline();
        this.io.success(`Queue workers running — supervisor pid ${report.pid}, ${report.workers.length} worker(s)`);

        for (const worker of report.workers)
        {
            this.io.comment(`Worker ${worker.slot}: pid ${worker.pid ?? "unknown"}`);
        }

        this.io.comment(`Entry: ${this.io.sanitise(report.entryRelativePath)}`);
        this.io.comment(`Console capture: ${this.io.sanitise(report.capturePath)}`);
        this.io.newline();
        this.io.commandHint(["bun voltis queue:status", "bun voltis queue:stop"], { lead: "Manage them with" });

        return ExitCode.Success;
    }

    /**
     * A restart whose check found the new workers could not start, and so
     * stopped nothing. Returns 1.
     */
    public renderStartCheckFailure(report: Exclude<QueueStartCheckReport, { outcome: "can-start" }>): number
    {
        switch (report.outcome)
        {
            case "cannot-start":
                this.io.error(
                    `The new queue workers could not start${QueueLaunchReportRenderer.describeCheckEnding(report)}, ` +
                    "so the running workers were not stopped, and keep taking jobs."
                );

                break;
            case "timed-out":
                this.io.error(
                    `The check that the new queue workers can start did not finish within ${report.waitedMs}ms, so ` +
                    "it was stopped, and the running workers were not stopped, and keep taking jobs."
                );

                break;
        }

        this.failureRenderer.renderCaptureTail(report.captureTail, report.capturePath);

        return ExitCode.Failure;
    }

    /**
     * How the check ended, as a parenthesis for the refusal: the code it
     * exited with, or the signal that ended it, or nothing when the
     * runtime reported neither.
     */
    private static describeCheckEnding(report: Extract<QueueStartCheckReport, { outcome: "cannot-start" }>): string
    {
        switch (report.ending.kind)
        {
            case "exited":
                return ` (the check exited with code ${report.ending.exitCode})`;

            case "signalled":
                return ` (the check was ended by ${report.ending.signal})`;

            case "unknown":
                return "";
        }
    }

    private renderStartFailed(report: Extract<QueueLaunchReport, { outcome: "start-failed" }>): void
    {
        const exitPart = report.exitCode !== null ? ` (the supervisor exited with code ${report.exitCode})` : "";

        if (report.survivingWorkerPids.length > 0)
        {
            this.io.error(
                `The queue workers could not start${exitPart}, and ${report.survivingWorkerPids.length} of the ` +
                `workers the supervisor started could not be stopped: pid ${report.survivingWorkerPids.join(", pid ")}.`
            );
            this.io.commandHint(
                report.survivingWorkerPids.map((pid) => `ps -p ${pid}`),
                { lead: "Inspect them with" }
            );
        }
        else if (report.statusFile.standing === "accounted-for")
        {
            this.io.error(`The queue workers could not start${exitPart} — nothing is left running.`);
        }
        else
        {
            this.io.error(`The queue workers could not start${exitPart}.`);
        }

        this.renderUncheckedStatusFile(report.statusFile);
        this.failureRenderer.renderCaptureTail(report.captureTail, report.capturePath);
    }

    /**
     * A status file the stop could not use, which leaves the workers it
     * would record unchecked: whether they have stopped is not confirmed.
     */
    private renderUncheckedStatusFile(statusFile: StatusFileStanding): void
    {
        switch (statusFile.standing)
        {
            case "accounted-for":
                return;

            case "unreadable":
                this.io.error(
                    `The status file at '${this.io.sanitise(statusFile.path)}' cannot be read: ` +
                    `${this.io.sanitise(statusFile.reason)}. The workers the supervisor started could not all be ` +
                    "checked, so whether they have stopped is not confirmed, and the instance files were kept."
                );
                this.io.comment(
                    "Check that no queue worker started from this app is still running, then remove the status file."
                );

                return;

            case "names-another-supervisor":
                this.io.error(
                    `The status file at '${this.io.sanitise(statusFile.path)}' names another supervisor, pid ` +
                    `${statusFile.pid}, so it was left in place, and the workers the supervisor started could not all ` +
                    "be checked."
                );
                this.io.commandHint("bun voltis queue:status", { lead: "See what is still running with" });

                return;
        }
    }

    private renderReadinessTimedOut(report: Extract<QueueLaunchReport, { outcome: "readiness-timed-out" }>): number
    {
        const readiness = `${report.readyWorkers} of ${report.totalWorkers} worker(s) were taking jobs`;

        if (report.stoppedEverything)
        {
            this.io.error(
                `The queue workers did not all become ready within ${report.waitedMs}ms (${readiness}) — ` +
                "they were stopped again; nothing is left running."
            );
        }
        else
        {
            this.io.error(
                `The queue workers did not all become ready within ${report.waitedMs}ms (${readiness}), and ` +
                "they could not be confirmed stopped — check for surviving processes."
            );
            this.io.commandHint("bun voltis queue:status", { lead: "See what is still running with" });
        }

        this.failureRenderer.renderCaptureTail(report.captureTail, report.capturePath);

        return ExitCode.Failure;
    }
}
