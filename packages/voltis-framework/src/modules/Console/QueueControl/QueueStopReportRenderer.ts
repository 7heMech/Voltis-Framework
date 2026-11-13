import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { DetachedQueueStopper } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import type { QueueStopReport, StatusFileStanding, WorkerStopRecord } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/** A status file the stop could not account for. */
type UncheckedStatusFile = Exclude<StatusFileStanding, { readonly standing: "accounted-for" }>;

/**
 * Turns a {@link QueueStopReport} into terminal output, shared by
 * `queue:stop` and `queue:restart`. Every pid, and every worker that
 * outlived its supervisor, is named, so nothing is left running unreported.
 * A stop that leaves a worker running, or a status file it could not
 * check, fails: it says so before it names a worker, never after a line
 * saying the workers stopped. Paths and reasons, which come from outside
 * the process, are sanitised where they are echoed.
 */
export class QueueStopReportRenderer
{
    public static readonly displayName: string = "QueueStopReportRenderer";

    public constructor(private readonly io: ConsoleIo) {}

    /** Renders the report, and returns 0 once nothing it names is left running, else 1. */
    public render(report: QueueStopReport): number
    {
        const survivingWorkerCount = report.workers.filter((worker) =>
            DetachedQueueStopper.hasGone(worker.termination) === false
        ).length;
        const statusFile = report.statusFile;

        if (survivingWorkerCount > 0)
        {
            this.renderSupervisorBesideSurvivors(report, survivingWorkerCount);
        }
        else if (statusFile.standing !== "accounted-for" && DetachedQueueStopper.hasSupervisorGone(report))
        {
            this.renderSupervisorBesideUncheckedStatusFile(report, statusFile);
        }
        else
        {
            this.renderSupervisor(report);

            if (statusFile.standing !== "accounted-for")
            {
                this.renderUncheckedStatusFile(statusFile);
            }
        }

        for (const worker of report.workers)
        {
            this.renderWorker(worker);
        }

        return DetachedQueueStopper.isFullyStopped(report) ? ExitCode.Success : ExitCode.Failure;
    }

    /**
     * Workers survive only once their supervisor has gone, so the
     * supervisor line says how it went and that the stop did not finish:
     * the workers' own lines follow.
     */
    private renderSupervisorBesideSurvivors(report: QueueStopReport, survivingWorkerCount: number): void
    {
        const supervisor = report.supervisor;
        let supervisorPart = `The queue supervisor (pid ${report.supervisorPid}) has stopped`;

        if (supervisor.outcome === "not-running")
        {
            supervisorPart = "The queue supervisor is not running";
        }
        else if (supervisor.outcome === "exited" && supervisor.forced)
        {
            supervisorPart = `The queue supervisor (pid ${report.supervisorPid}) did not stop within the wait and was force-killed ` +
                `after ${supervisor.waitedMs}ms`;
        }

        this.io.error(
            `${supervisorPart}, but ${survivingWorkerCount} of the workers it started could not be stopped, so ` +
            "the queue is not fully stopped. The instance files were kept, so 'queue:status' still shows those workers."
        );
    }

    /**
     * The supervisor has gone, but the status file could not be read, or
     * names another supervisor, so the workers it records were not checked:
     * the stop did not finish, and the line says so in place of a success.
     */
    private renderSupervisorBesideUncheckedStatusFile(report: QueueStopReport, statusFile: UncheckedStatusFile): void
    {
        const supervisor = report.supervisor;
        let supervisorPart = `The queue supervisor (pid ${report.supervisorPid}) has stopped`;

        if (supervisor.outcome === "not-running")
        {
            supervisorPart = report.supervisorPid === null
                ? "The queue supervisor lock names no running supervisor"
                : `The queue supervisor the lock names (pid ${report.supervisorPid}) is not running`;
        }
        else if (supervisor.outcome === "exited" && supervisor.forced)
        {
            supervisorPart = `The queue supervisor (pid ${report.supervisorPid}) did not stop within the wait and was force-killed ` +
                `after ${supervisor.waitedMs}ms`;
        }

        const statusPath = this.io.sanitise(statusFile.path);

        switch (statusFile.standing)
        {
            case "unreadable":
                this.io.error(
                    `${supervisorPart}, but the status file at '${statusPath}' cannot be read: ` +
                    `${this.io.sanitise(statusFile.reason)}. The workers it records could not be found, so whether they ` +
                    "have stopped is not confirmed, and the instance files were kept."
                );
                this.io.comment(
                    "Check that no queue worker started from this app is still running, then remove the status file and " +
                    "run 'queue:stop' again."
                );

                return;
            case "names-another-supervisor":
                this.io.error(
                    `${supervisorPart}, but the status file at '${statusPath}' names another supervisor, pid ` +
                    `${statusFile.pid}, so it was left in place, and the workers it records were neither checked nor ` +
                    "stopped."
                );
                this.io.commandHint(["bun voltis queue:status", "bun voltis queue:stop"], {
                    lead: "See that supervisor, then stop it, with",
                });

                return;
        }
    }

    /** Beside a supervisor still running, or not signalled, the status file it could not check gets a line of its own. */
    private renderUncheckedStatusFile(statusFile: UncheckedStatusFile): void
    {
        const statusPath = this.io.sanitise(statusFile.path);

        switch (statusFile.standing)
        {
            case "unreadable":
                this.io.error(
                    `The status file at '${statusPath}' cannot be read: ${this.io.sanitise(statusFile.reason)}, so the ` +
                    "workers it records could not be checked."
                );

                return;
            case "names-another-supervisor":
                this.io.error(
                    `The status file at '${statusPath}' names another supervisor, pid ${statusFile.pid}, so it was left in ` +
                    "place, and the workers it records were not checked."
                );

                return;
        }
    }

    private renderSupervisor(report: QueueStopReport): void
    {
        const supervisor = report.supervisor;
        const pid = report.supervisorPid;

        switch (supervisor.outcome)
        {
            case "not-running":
                this.renderNoSupervisor(report);

                return;
            case "not-signalled":
                this.io.error(
                    `The queue supervisor lock is missing or does not name a pid, and the status file names pid ${pid}, ` +
                    `which is running, but its heartbeat is too old to vouch that pid ${pid} is still the supervisor. ` +
                    "Nothing was signalled and the instance files were kept, since the pid may now belong to an unrelated process."
                );
                this.io.commandHint(`ps -p ${pid}`, { lead: "Check what the pid is with" });
                this.io.commandHint(`kill ${pid}`, { lead: "If it is the supervisor, stop it, letting its workers finish their jobs, with" });

                return;
            case "already-gone":
                this.io.success(`Queue workers stopped — supervisor pid ${pid}.`);

                return;
            case "exited":
                if (supervisor.forced)
                {
                    this.io.warn(
                        `The supervisor (pid ${pid}) did not stop within the wait, so it was force-killed after ` +
                        `${supervisor.waitedMs}ms.`
                    );

                    return;
                }

                this.io.success(`Queue workers stopped — supervisor pid ${pid}, ${supervisor.waitedMs}ms.`);

                return;
            case "kill-withheld":
                this.io.error(
                    `The supervisor (pid ${pid}) survived SIGTERM for ${supervisor.waitedMs}ms, and its status file ` +
                    "could not vouch for its pid, so SIGKILL was not sent: the pid may now belong to an unrelated process."
                );
                this.io.commandHint(`kill -9 ${pid}`, { lead: "If you are certain it is the supervisor, end it with" });

                return;
            case "survived-kill":
                this.io.error(
                    `The supervisor (pid ${pid}) survived SIGKILL after ${supervisor.waitedMs}ms — ` +
                    `inspect it with 'ps -p ${pid}'.`
                );

                return;
            case "unsignallable":
                this.io.error(
                    `Cannot signal the supervisor (pid ${pid}): ${this.io.sanitise(supervisor.reason)} — ` +
                    "the process may belong to another user."
                );

                return;
        }
    }

    /**
     * No supervisor was running. Workers it left running, which this stop
     * then stopped, are named after this line, so it never says the
     * workers are not running beside one it stopped.
     */
    private renderNoSupervisor(report: QueueStopReport): void
    {
        const hasStoppedWorkers = report.workers.some((worker) => worker.termination.outcome === "exited");

        if (hasStoppedWorkers)
        {
            this.io.comment(
                "The queue supervisor is not running, as it was killed or crashed, so the workers it left running were " +
                (report.cleanedStaleFiles ? "stopped, and the files it left behind removed." : "stopped.")
            );

            return;
        }

        this.io.comment(
            report.cleanedStaleFiles
                ? "Queue workers are not running — removed the files a supervisor that was killed or crashed left behind."
                : "Queue workers are not running."
        );
    }

    private renderWorker(worker: WorkerStopRecord): void
    {
        const label = `Worker ${worker.slot} (pid ${worker.pid})`;
        const termination = worker.termination;

        switch (termination.outcome)
        {
            case "already-gone":
                return;
            case "exited":
                this.io.warn(
                    termination.forced
                        ? `${label} outlived its supervisor, and was force-killed after ${termination.waitedMs}ms.`
                        : `${label} outlived its supervisor, and was stopped.`
                );

                return;
            case "kill-withheld":
                this.io.error(
                    `${label} outlived its supervisor and survived SIGTERM, and the status file is too old to vouch ` +
                    "for its pid, so SIGKILL was not sent."
                );
                this.io.commandHint(`kill -9 ${worker.pid}`, { lead: "If you are certain it is the worker, end it with" });

                return;
            case "survived-kill":
                this.io.error(`${label} survived SIGKILL — inspect it with 'ps -p ${worker.pid}'.`);

                return;
            case "unsignallable":
                this.io.error(`Cannot signal ${label}: ${this.io.sanitise(termination.reason)}.`);

                return;
        }
    }
}
