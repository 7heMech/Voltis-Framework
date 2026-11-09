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

        if (supervisorPid === null)
        {
            return this.renderStoppedCleanly(pidFile, statusFile);
        }

        const recordedSnapshot = statusFile.read();
        const snapshot = recordedSnapshot !== null && recordedSnapshot.pid === supervisorPid ? recordedSnapshot : null;

        if (this.signaller.isAlive(supervisorPid) === false)
        {
            return this.renderUncleanExit(supervisorPid, snapshot);
        }

        return this.renderRunning(supervisorPid, snapshot);
    }

    private renderStoppedCleanly(pidFile: QueuePidFile, statusFile: QueueStatusFile): number
    {
        this.io.comment("Queue workers are not running.");

        // A malformed lock or an orphaned status file is leftover state
        // worth pointing at — but removing it is stop's job.
        if (existsSync(pidFile.path) || existsSync(statusFile.path))
        {
            this.io.commandHint("bun voltis queue:stop", { lead: "Stale instance files remain — clean up with" });
        }

        return Command.FAILURE;
    }

    private renderUncleanExit(supervisorPid: number, snapshot: QueueStatusSnapshot | null): number
    {
        this.io.warn(`Queue workers are not supervised — the supervisor lock names pid ${supervisorPid}, which is dead.`);
        this.io.comment(
            "A supervisor that stops removes its instance files, so the last one was killed or crashed. Its " +
            "workers stop themselves once their supervisor has gone."
        );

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

        this.io.comment(`Console capture: ${new QueueCaptureLog(this.context.basePath).path}`);
        this.io.newline();
        this.io.commandHint("bun voltis queue:stop", { lead: "Stop any worker still running and clean up with" });

        return Command.FAILURE;
    }

    private renderRunning(supervisorPid: number, snapshot: QueueStatusSnapshot | null): number
    {
        if (snapshot === null)
        {
            this.io.success(`Queue workers are supervised — supervisor pid ${supervisorPid}.`);
            this.io.warn(
                "Worker details are unavailable — the status file is missing or does not match the running supervisor."
            );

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

        statusLines.push({ label: "Capture", value: new QueueCaptureLog(this.context.basePath).path });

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
