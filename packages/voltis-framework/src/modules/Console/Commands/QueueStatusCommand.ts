import { existsSync } from "node:fs";

import { Command } from "@voltis/modules/Console/Command";
import type { BoxLine } from "@voltis/modules/Console/Io/BoxRenderer";
import { DetachedQueueStopper } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { DetachedControlCommand } from "@voltis/modules/Console/ServerControl/DetachedControlCommand";
import { InstanceTimeDescriber } from "@voltis/modules/Console/ServerControl/InstanceTimeDescriber";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { QueueStatusFileReading } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusFileReading";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { InstanceHeartbeat } from "@voltis/modules/Server/Instance/InstanceHeartbeat";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";

/**
 * Implements `voltis queue:status` — read-only: it reports and never
 * changes the instance files (`queue:stop` owns cleanup).
 *
 * Three states, distinguished so an operator learns not just whether the
 * workers run but how the last supervisor ended:
 *
 * - **running** — the supervisor is alive: each worker's state, pid and
 *   restarts, from its status file; exit 0.
 * - **stopped cleanly** — no instance files: a supervisor that stopped
 *   its workers removed them; exit 1.
 * - **exited uncleanly** — the lock names a dead supervisor: it was
 *   killed or crashed, so its workers stopped themselves, or are still
 *   stopping. Each one still alive is named; exit 1.
 *
 * A status file it cannot read is never taken for a missing one: the
 * command names its path and why it cannot be read. With no usable lock,
 * a status file naming a running process is reported as a supervisor that
 * may be running without its lock, never as workers that are not running.
 * Something other than a file at either path fails the command with
 * `QueueInstanceFileError`, naming the path.
 *
 * Every value read from the status file is sanitised at the echo.
 */
export class QueueStatusCommand extends DetachedControlCommand
{
    public static override readonly displayName: string = "QueueStatusCommand";

    public static readonly signature = defineSignature("queue:status");

    public static readonly description = "Show whether the queue workers 'queue:start' started are running, and each worker's state.";

    public static override readonly runsInRequestScope: boolean = false;

    private readonly signaller: ProcessSignaller = new ProcessSignaller();

    public async handle(): Promise<number>
    {
        await this.assertVoltisAppRoot();

        const pidFile = new QueuePidFile(this.context.basePath);
        const statusFile = new QueueStatusFile(this.context.basePath);
        const supervisorPid = pidFile.read();
        const statusReading = statusFile.read();

        if (supervisorPid === null)
        {
            return this.renderWithoutLock(pidFile, statusFile, statusReading);
        }

        const snapshot = statusReading.outcome === "read" && statusReading.snapshot.pid === supervisorPid
            ? statusReading.snapshot
            : null;

        if (this.signaller.isAlive(supervisorPid) === false)
        {
            return this.renderUncleanExit(supervisorPid, statusFile, statusReading, snapshot);
        }

        return this.renderRunning(supervisorPid, statusFile, statusReading, snapshot);
    }

    /**
     * No usable lock. A status file naming a running process may be a
     * supervisor whose lock was removed by hand, so it is reported as one,
     * with whether its heartbeat vouches for the pid; otherwise the workers
     * are not running, and a status file that cannot be read is named.
     */
    private renderWithoutLock(pidFile: QueuePidFile, statusFile: QueueStatusFile, statusReading: QueueStatusFileReading): number
    {
        if (statusReading.outcome === "read" && this.signaller.isAlive(statusReading.snapshot.pid))
        {
            return this.renderSupervisorWithoutLock(statusReading.snapshot);
        }

        this.io.comment("Queue workers are not running.");

        if (statusReading.outcome === "unreadable")
        {
            this.io.warn(
                `The status file at '${this.io.sanitise(statusFile.path)}' cannot be read: ` +
                `${this.io.sanitise(statusReading.reason)}.`
            );
            this.renderUnreadableStatusFileAdvice();

            return Command.FAILURE;
        }

        // A malformed lock or an orphaned status file is leftover state
        // worth pointing at — but removing it is stop's job.
        if (existsSync(pidFile.path) || existsSync(statusFile.path))
        {
            this.io.commandHint("bun voltis queue:stop", { lead: "Stale instance files remain — clean up with" });
        }

        return Command.FAILURE;
    }

    private renderSupervisorWithoutLock(snapshot: QueueStatusSnapshot): number
    {
        const pid = snapshot.pid;

        if (InstanceHeartbeat.isFresh(snapshot.heartbeatAt, DetachedQueueStopper.HEARTBEAT_FRESHNESS_WINDOW_MS))
        {
            this.io.warn(
                `The queue supervisor lock is missing or does not name a pid, but the status file names pid ${pid}, ` +
                "which is running and wrote its heartbeat recently: the supervisor is running without its lock."
            );
            this.io.commandHint("bun voltis queue:stop", { lead: "Stop it, and remove its files, with" });

            return Command.FAILURE;
        }

        this.io.warn(
            `The queue supervisor lock is missing or does not name a pid, and the status file names pid ${pid}, which ` +
            `is running, but its heartbeat is too old to show that pid ${pid} is still the supervisor: the pid may now ` +
            "belong to an unrelated process."
        );
        this.io.commandHint(`ps -p ${pid}`, { lead: "Check what the pid is with" });

        return Command.FAILURE;
    }

    /** `queue:stop` keeps a status file it cannot read, so removing it is left to the operator. */
    private renderUnreadableStatusFileAdvice(): void
    {
        this.io.comment(
            "Remove the status file once no queue worker started from this app is still running: 'queue:stop' keeps " +
            "a status file it cannot read."
        );
    }

    /**
     * Why there are no worker details for the supervisor the lock names:
     * no status file, one that cannot be read, or one another supervisor
     * wrote.
     */
    private describeMissingDetails(statusFile: QueueStatusFile, statusReading: QueueStatusFileReading): string
    {
        switch (statusReading.outcome)
        {
            case "missing":
                return "the status file is missing";
            case "unreadable":
                return `the status file at '${this.io.sanitise(statusFile.path)}' cannot be read: ${this.io.sanitise(statusReading.reason)}`;
            case "read":
                return `the status file names another supervisor, pid ${statusReading.snapshot.pid}`;
        }
    }

    private renderUncleanExit(
        supervisorPid: number,
        statusFile: QueueStatusFile,
        statusReading: QueueStatusFileReading,
        snapshot: QueueStatusSnapshot | null
    ): number
    {
        this.io.warn(`Queue workers are not supervised — the supervisor lock names pid ${supervisorPid}, which is dead.`);
        this.io.comment(
            "A supervisor that stops removes its instance files, so the last one was killed or crashed. Its " +
            "workers stop themselves once their supervisor has gone."
        );

        if (snapshot === null && statusReading.outcome !== "missing")
        {
            this.io.warn(`Worker details are unavailable — ${this.describeMissingDetails(statusFile, statusReading)}.`);
        }

        if (snapshot !== null)
        {
            this.io.newline();
            this.io.comment(`Started: ${this.io.sanitise(snapshot.startedAt)}`);
            this.io.comment(`Last heartbeat: ${InstanceTimeDescriber.describeAge(snapshot.heartbeatAt)}`);

            for (const worker of snapshot.workers)
            {
                if (worker.pid !== null && this.signaller.isAlive(worker.pid))
                {
                    this.io.warn(`Worker ${worker.slot} (pid ${worker.pid}) is still running, and is stopping itself.`);
                }
            }
        }

        this.io.comment(`Console capture: ${this.io.sanitise(new QueueCaptureLog(this.context.basePath).path)}`);
        this.io.newline();

        if (statusReading.outcome === "unreadable")
        {
            this.renderUnreadableStatusFileAdvice();
        }
        else
        {
            this.io.commandHint("bun voltis queue:stop", { lead: "Stop any worker still running and clean up with" });
        }

        return Command.FAILURE;
    }

    private renderRunning(
        supervisorPid: number,
        statusFile: QueueStatusFile,
        statusReading: QueueStatusFileReading,
        snapshot: QueueStatusSnapshot | null
    ): number
    {
        if (snapshot === null)
        {
            this.io.success(`Queue workers are supervised — supervisor pid ${supervisorPid}.`);
            this.io.warn(`Worker details are unavailable — ${this.describeMissingDetails(statusFile, statusReading)}.`);

            return Command.SUCCESS;
        }

        const startOptions = snapshot.startOptions;
        const statusLines: BoxLine[] = [
            { label: "Status", value: `running — supervisor pid ${supervisorPid}` },
            { label: "Workers", value: this.describeWorkerCounts(snapshot.workers) },
            { label: "Connection", value: startOptions.connection === null ? "the default connection" : this.io.sanitise(startOptions.connection) },
            { label: "Queues", value: startOptions.queues === null ? "every queue" : this.io.sanitise(startOptions.queues) },
            { label: "Recycle", value: this.describeRecycling(startOptions.maxJobs, startOptions.maxSeconds) },
            { label: "Uptime", value: InstanceTimeDescriber.describeUptime(snapshot.startedAt) },
            { label: "Heartbeat", value: InstanceTimeDescriber.describeAge(snapshot.heartbeatAt) },
            { label: "Entry", value: this.io.sanitise(snapshot.entry) },
        ];

        for (const worker of snapshot.workers)
        {
            statusLines.push({ label: `Worker ${worker.slot}`, value: this.describeWorker(worker) });
        }

        statusLines.push({ label: "Capture", value: this.io.sanitise(new QueueCaptureLog(this.context.basePath).path) });

        this.io.newline();
        this.io.box("Voltis Queue", statusLines);
        this.io.newline();

        const heartbeatAgeMs = InstanceHeartbeat.ageMsOf(snapshot.heartbeatAt);

        if (heartbeatAgeMs !== null && heartbeatAgeMs > DetachedQueueStopper.HEARTBEAT_FRESHNESS_WINDOW_MS)
        {
            this.io.warn(
                "The status heartbeat is stale — the details above may be out of date " +
                "(the supervisor is alive but may be stuck)."
            );
        }
        else if (heartbeatAgeMs !== null && heartbeatAgeMs < -DetachedQueueStopper.HEARTBEAT_FRESHNESS_WINDOW_MS)
        {
            this.io.warn(
                "The status heartbeat is timestamped in the future — the host clock has stepped back since it " +
                "was written, or the status file has been edited, so the details above cannot be trusted as fresh."
            );
        }

        if (snapshot.workers.some((worker) => worker.state === WorkerSlotState.Failing))
        {
            this.io.warn("A worker is failing: it keeps exiting, and is restarted after a backoff. Its output is in the capture log.");
        }

        return Command.SUCCESS;
    }

    private describeWorkerCounts(workers: readonly WorkerSlotSnapshot[]): string
    {
        const countsByState = new Map<string, number>();

        for (const worker of workers)
        {
            countsByState.set(worker.state, (countsByState.get(worker.state) ?? 0) + 1);
        }

        const breakdown = [...countsByState].map(([state, count]) => `${count} ${state}`).join(", ");

        return `${workers.length} (${breakdown})`;
    }

    private describeRecycling(maxJobs: number | null, maxSeconds: number | null): string
    {
        const limits = [
            ...(maxJobs === null ? [] : [`after ${maxJobs} job(s)`]),
            ...(maxSeconds === null ? [] : [`after ${maxSeconds}s`]),
        ];

        return limits.length === 0 ? "never" : limits.join(", or ");
    }

    private describeWorker(worker: WorkerSlotSnapshot): string
    {
        const details = [
            ...(worker.pid === null ? [] : [`pid ${worker.pid}`]),
            ...(worker.state === WorkerSlotState.Failing && worker.restartsAt !== null
                ? [`restarts ${InstanceTimeDescriber.describeUntil(worker.restartsAt)}`]
                : []),
            `${worker.restarts} restart(s)`,
            ...(worker.lastExit === null ? [] : [`last exit: ${this.describeLastExit(worker.lastExit)}`]),
        ];

        return `${worker.state} — ${details.join(", ")}`;
    }

    private describeLastExit(lastExit: NonNullable<WorkerSlotSnapshot["lastExit"]>): string
    {
        if (lastExit.code !== null)
        {
            return `code ${lastExit.code}`;
        }

        return lastExit.signal === null ? "could not be started" : this.io.sanitise(lastExit.signal);
    }
}
