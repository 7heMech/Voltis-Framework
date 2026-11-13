import { existsSync } from "node:fs";

import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import { QueueSupervisor } from "@voltis/modules/Queue/Supervisor/QueueSupervisor";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { QueueStatusSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { InstanceHeartbeat } from "@voltis/modules/Server/Instance/InstanceHeartbeat";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import type { TerminationOutcome } from "@voltis/modules/Server/Instance/ProcessTerminator";

/** How the supervisor ended, or `not-running` when no live supervisor was found. */
export type SupervisorStopOutcome = { readonly outcome: "not-running" } | TerminationOutcome;

/** A worker the status file recorded that was still running once its supervisor had gone. */
export type WorkerStopRecord = {
    readonly slot: number;
    readonly pid: number;
    readonly termination: TerminationOutcome;
};

export type QueueStopReport = {
    /** The pid the supervisor lock named, or `null` when there was no usable lock. */
    readonly supervisorPid: number | null;
    readonly supervisor: SupervisorStopOutcome;

    /**
     * Workers that outlived their supervisor and had to be stopped by this
     * command, and how each ended.
     */
    readonly workers: readonly WorkerStopRecord[];

    /** Whether files left by a supervisor that was killed or crashed were removed. */
    readonly cleanedStaleFiles: boolean;
};

/**
 * The `queue:stop` engine: SIGTERM to the supervisor, which drains and
 * stops its workers, a bounded wait, then SIGKILL; then any worker that
 * outlived its supervisor, all at once; then the instance files.
 *
 * The pids it may signal, the supervisor's and its workers', and whether
 * the snapshot's heartbeat is fresh, are read before the first signal.
 * SIGKILL needs that fresh heartbeat beside a matching pid, since pids are
 * reused: a process it cannot vouch for gets SIGTERM only, and the report
 * says so.
 *
 * Whether the workers need stopping at all is decided once the supervisor
 * has gone, by whether its status file is still there. A supervisor that
 * stopped by itself and stopped every worker removed that file, so its
 * workers are left alone. One that was killed, or had already died, may
 * have left workers running, and one that could not stop a worker even
 * with SIGKILL kept the file: each worker recorded and still alive is
 * stopped, all at once, so no worker is left running unreported.
 */
export class DetachedQueueStopper
{
    public static readonly displayName: string = "DetachedQueueStopper";

    /** Head-room on top of the supervisor's recorded stop budget, for its own exit. */
    public static readonly STOP_BUDGET_BUFFER_MS: number = 5_000;

    /** The wait when no status file supplied the supervisor's stop budget. */
    public static readonly FALLBACK_WAIT_MS: number =
        WorkerStopBudget.FALLBACK_MS + ProcessTerminator.FORCED_KILL_WAIT_MS + DetachedQueueStopper.STOP_BUDGET_BUFFER_MS;

    /**
     * How recent the snapshot's heartbeat must be to vouch for the pids in
     * it: three missed beats plus slack.
     */
    public static readonly HEARTBEAT_FRESHNESS_WINDOW_MS: number = QueueSupervisor.HEARTBEAT_INTERVAL_MS * 3 + 10_000;

    private readonly pidFile: QueuePidFile;
    private readonly statusFile: QueueStatusFile;
    private readonly signaller: ProcessSignaller;
    private readonly terminator: ProcessTerminator;

    public constructor(options: {
        readonly basePath: string;
        readonly pidFile?: QueuePidFile;
        readonly statusFile?: QueueStatusFile;
        readonly signaller?: ProcessSignaller;
    })
    {
        this.pidFile = options.pidFile ?? new QueuePidFile(options.basePath);
        this.statusFile = options.statusFile ?? new QueueStatusFile(options.basePath);
        this.signaller = options.signaller ?? new ProcessSignaller();
        this.terminator = new ProcessTerminator(this.signaller);
    }

    /** Whether the report leaves nothing running: the supervisor gone, and every worker it named. */
    public static isFullyStopped(report: QueueStopReport): boolean
    {
        const hasSupervisorGone = report.supervisor.outcome === "not-running" || DetachedQueueStopper.hasGone(report.supervisor);

        return hasSupervisorGone && report.workers.every((worker) => DetachedQueueStopper.hasGone(worker.termination));
    }

    /** Whether a process it signalled is no longer running, whether or not it had to be forced. */
    public static hasGone(termination: TerminationOutcome): boolean
    {
        return termination.outcome === "already-gone" || termination.outcome === "exited";
    }

    /**
     * Stops the supervisor the lock names, then any worker its status file
     * records that outlived it.
     *
     * `supervisorHasExited` is for a caller that saw the supervisor's own
     * process exit, as `queue:start` does through the handle it spawned:
     * the supervisor is then taken as not running and its pid is never
     * signalled, since another process may have been given that pid since.
     */
    public async stop(options?: {
        readonly timeoutOverrideMs?: number;
        readonly supervisorHasExited?: boolean;
    }): Promise<QueueStopReport>
    {
        const supervisorPid = this.pidFile.read();
        const snapshot = this.snapshotFor(supervisorPid);
        const isVouchedFor = snapshot !== null
            && supervisorPid !== null
            && InstanceHeartbeat.isFresh(snapshot.heartbeatAt, DetachedQueueStopper.HEARTBEAT_FRESHNESS_WINDOW_MS);
        const hadInstanceFiles = existsSync(this.pidFile.path) || existsSync(this.statusFile.path);

        if (supervisorPid === null || options?.supervisorHasExited === true || this.signaller.isAlive(supervisorPid) === false)
        {
            const workers = await this.stopRemainingWorkers(snapshot, isVouchedFor);
            const report: QueueStopReport = {
                supervisorPid: supervisorPid,
                supervisor: { outcome: "not-running" },
                workers: workers,
                cleanedStaleFiles: hadInstanceFiles && workers.every((worker) => DetachedQueueStopper.hasGone(worker.termination)),
            };

            this.removeInstanceFilesWhenStopped(report);

            return report;
        }

        const supervisor = await this.terminator.terminate(supervisorPid, {
            gracefulWaitMs: options?.timeoutOverrideMs ?? this.waitBudgetMs(snapshot),
            mayForceKill: isVouchedFor,
        });

        if (supervisor.outcome !== "already-gone" && supervisor.outcome !== "exited")
        {
            return { supervisorPid: supervisorPid, supervisor: supervisor, workers: [], cleanedStaleFiles: false };
        }

        // A supervisor that ran its own stop removed its status file once
        // its workers had gone. One still there means it was killed first,
        // or kept the file for a worker it could not stop.
        const stoppedItsOwnWorkers = this.statusFile.read() === null;
        const report: QueueStopReport = {
            supervisorPid: supervisorPid,
            supervisor: supervisor,
            workers: stoppedItsOwnWorkers ? [] : await this.stopRemainingWorkers(snapshot, isVouchedFor),
            cleanedStaleFiles: false,
        };

        this.removeInstanceFilesWhenStopped(report);

        return report;
    }

    /** The snapshot, when it belongs to the supervisor the lock names, or there is no lock to compare. */
    private snapshotFor(supervisorPid: number | null): QueueStatusSnapshot | null
    {
        const snapshot = this.statusFile.read();

        if (snapshot === null || (supervisorPid !== null && snapshot.pid !== supervisorPid))
        {
            return null;
        }

        return snapshot;
    }

    private waitBudgetMs(snapshot: QueueStatusSnapshot | null): number
    {
        return snapshot === null
            ? DetachedQueueStopper.FALLBACK_WAIT_MS
            : snapshot.stopBudgetMs + DetachedQueueStopper.STOP_BUDGET_BUFFER_MS;
    }

    /** Each worker the snapshot recorded that is still alive, stopped in parallel. */
    private async stopRemainingWorkers(
        snapshot: QueueStatusSnapshot | null,
        isVouchedFor: boolean
    ): Promise<readonly WorkerStopRecord[]>
    {
        if (snapshot === null)
        {
            return [];
        }

        const remainingWorkers = snapshot.workers.filter(
            (worker): worker is typeof worker & { readonly pid: number } =>
                worker.pid !== null && this.signaller.isAlive(worker.pid)
        );

        return await Promise.all(remainingWorkers.map(async (worker): Promise<WorkerStopRecord> => ({
            slot: worker.slot,
            pid: worker.pid,
            termination: await this.terminator.terminate(worker.pid, {
                gracefulWaitMs: snapshot.stopBudgetMs,
                mayForceKill: isVouchedFor,
            }),
        })));
    }

    /**
     * The files go once nothing they name is left running. While a worker
     * survives, they stay, so `queue:status` still shows it.
     */
    private removeInstanceFilesWhenStopped(report: QueueStopReport): void
    {
        if (DetachedQueueStopper.isFullyStopped(report) === false)
        {
            return;
        }

        this.statusFile.remove();
        this.pidFile.remove();
    }
}
