import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { DetachedQueueStopper } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import type { QueueStopReport, WorkerStopRecord } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/**
 * Turns a {@link QueueStopReport} into terminal output, shared by
 * `queue:stop` and `queue:restart`. Every pid, and every worker that
 * outlived its supervisor, is named, so nothing is left running unreported.
 * A stop that leaves a worker running fails: it says so before it names
 * the worker, never after a line saying the workers stopped.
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

        if (survivingWorkerCount > 0)
        {
            this.renderSupervisorBesideSurvivors(report, survivingWorkerCount);
        }
        else
        {
            this.renderSupervisor(report);
        }

        for (const worker of report.workers)
        {
            this.renderWorker(worker);
        }

        return DetachedQueueStopper.isFullyStopped(report) ? ExitCode.Success : ExitCode.Failure;
    }

    /**
     * Workers survive only once their supervisor has gone, so the
     * supervisor line says it has gone and that the stop did not finish:
     * the workers' own lines follow.
     */
    private renderSupervisorBesideSurvivors(report: QueueStopReport, survivingWorkerCount: number): void
    {
        const supervisorPart = report.supervisor.outcome === "not-running"
            ? "The queue supervisor is not running"
            : `The queue supervisor (pid ${report.supervisorPid}) has stopped`;

        this.io.error(
            `${supervisorPart}, but ${survivingWorkerCount} of the workers it started could not be stopped, so ` +
            "the queue is not fully stopped. The instance files were kept, so 'queue:status' still shows those workers."
        );
    }

    private renderSupervisor(report: QueueStopReport): void
    {
        const supervisor = report.supervisor;
        const pid = report.supervisorPid;

        switch (supervisor.outcome)
        {
            case "not-running":
                this.io.comment(
                    report.cleanedStaleFiles
                        ? "Queue workers are not running — removed the files a supervisor that was killed or crashed left behind."
                        : "Queue workers are not running."
                );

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
