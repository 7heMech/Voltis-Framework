import { existsSync } from "node:fs";

import { QueuePidFile } from "#voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "#voltis/modules/Queue/Supervisor/QueueStatusFile";
import { QueueSupervisor } from "#voltis/modules/Queue/Supervisor/QueueSupervisor";
import { WorkerStopBudget } from "#voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { QueueStatusFileReading } from "#voltis/modules/Queue/Supervisor/Types/QueueStatusFileReading";
import type { QueueStatusSnapshot } from "#voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { InstanceHeartbeat } from "#voltis/modules/Server/Instance/InstanceHeartbeat";
import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";
import { ProcessTerminator } from "#voltis/modules/Server/Instance/ProcessTerminator";
import type { TerminationOutcome } from "#voltis/modules/Server/Instance/ProcessTerminator";

/**
 * How the supervisor ended, or why it was not signalled:
 *
 * - `not-running`: no live supervisor was found, or the caller saw it exit.
 * - `not-signalled`: with no usable lock, the status file names a process
 *   that is running, but its heartbeat is too old to vouch that the
 *   process is still the supervisor, so neither it nor the workers the file
 *   records were signalled.
 * - otherwise, how the supervisor ended once it was sent SIGTERM.
 */
export type SupervisorStopOutcome =
    | { readonly outcome: "not-running" }
    | { readonly outcome: "not-signalled" }
    | TerminationOutcome;

/** A worker the status file recorded that was still running once its supervisor had gone. */
export type WorkerStopRecord = {
    readonly slot: number;
    readonly pid: number;
    readonly termination: TerminationOutcome;
};

/**
 * Whether the stop could account for the workers the status file records:
 *
 * - `accounted-for`: there was no status file, or it was the supervisor's
 *   own, so every worker it records was checked, or the supervisor
 *   removed it after stopping them itself.
 * - `names-another-supervisor`: the status file names a supervisor other
 *   than the one the lock names. It was left in place, and the workers it
 *   records were neither checked nor signalled.
 * - `unreadable`: the status file could not be read, for `reason`. It was
 *   left in place, and the workers it records could not be found, so
 *   whether they have stopped is not confirmed.
 */
export type StatusFileStanding =
    | { readonly standing: "accounted-for" }
    | { readonly standing: "names-another-supervisor"; readonly path: string; readonly pid: number }
    | { readonly standing: "unreadable"; readonly path: string; readonly reason: string };

export type QueueStopReport = {
    /**
     * The pid the stop took to be the supervisor's: the one the lock
     * named, or, with no usable lock, the one the status file named.
     * `null` when neither named one.
     */
    readonly supervisorPid: number | null;
    readonly supervisor: SupervisorStopOutcome;

    /**
     * Workers that outlived their supervisor and had to be stopped by this
     * command, and how each ended.
     */
    readonly workers: readonly WorkerStopRecord[];

    /** Whether files left by a supervisor that was killed or crashed were removed. */
    readonly cleanedStaleFiles: boolean;

    readonly statusFile: StatusFileStanding;
};

/**
 * What the stop does about the supervisor, and the pid it takes to be the
 * supervisor's: `signal` sends it SIGTERM; `skip-not-running` goes
 * straight to the workers it may have left, with `pid` `null` when
 * neither file names one; `skip-unvouched` signals nothing at all.
 */
type SupervisorPlan =
    | { readonly action: "signal"; readonly pid: number }
    | { readonly action: "skip-not-running"; readonly pid: number | null }
    | { readonly action: "skip-unvouched"; readonly pid: number };

/** What the files said before the first signal, and what the stop may do because of it. */
type StopPlan = {
    readonly supervisor: SupervisorPlan;

    /**
     * The snapshot whose workers the stop may signal, read before any
     * signal, or `null` when the status file is missing, unreadable or
     * another supervisor's: `statusFile` says which.
     */
    readonly snapshot: QueueStatusSnapshot | null;

    /** Whether a fresh heartbeat beside a matching pid lets SIGKILL follow an expired wait. */
    readonly isVouchedFor: boolean;
    readonly statusFile: StatusFileStanding;
};

/**
 * The `queue:stop` engine: SIGTERM to the supervisor, which drains and
 * stops its workers, a bounded wait, then SIGKILL; then any worker that
 * outlived its supervisor, all at once; then the instance files.
 *
 * The supervisor is the process the lock names. With no usable lock, a
 * status file naming a running process with a fresh heartbeat names the
 * supervisor instead; one whose heartbeat is stale may name a process
 * that has since been given the pid, so nothing is signalled. The pids it
 * may signal, the supervisor's and its workers', and whether the
 * snapshot's heartbeat is fresh, are read before the first signal.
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
 * stopped, all at once, so no worker is left running unreported. A status
 * file that cannot be read, or that names a supervisor other than the
 * lock's, is never removed, and the stop is not reported as complete,
 * since the workers it records could not be checked.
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

    /**
     * Whether the report leaves nothing running: the supervisor gone, every
     * worker it named gone, and nothing in the status file left unchecked.
     */
    public static isFullyStopped(report: QueueStopReport): boolean
    {
        return DetachedQueueStopper.hasSupervisorGone(report)
            && report.workers.every((worker) => DetachedQueueStopper.hasGone(worker.termination))
            && report.statusFile.standing === "accounted-for";
    }

    /** Whether the supervisor is known not to be running: it was not running, or it ended once signalled. */
    public static hasSupervisorGone(report: QueueStopReport): boolean
    {
        switch (report.supervisor.outcome)
        {
            case "not-running":
                return true;
            case "not-signalled":
                return false;
            default:
                return DetachedQueueStopper.hasGone(report.supervisor);
        }
    }

    /** Whether a process it signalled is no longer running, whether or not it had to be forced. */
    public static hasGone(termination: TerminationOutcome): boolean
    {
        return termination.outcome === "already-gone" || termination.outcome === "exited";
    }

    /**
     * Stops the supervisor, then any worker its status file records that
     * outlived it.
     *
     * `timeoutOverrideMs` replaces the recorded wait for the supervisor,
     * and for each worker left behind, and is a positive safe integer of
     * milliseconds, refused with a `RangeError` before anything is read or
     * signalled. Each wait is polled in short steps, never armed as one
     * timer, so a long wait has no ceiling.
     *
     * `supervisorHasExited` is for a caller that saw the supervisor's own
     * process exit, as `queue:start` does through the handle it spawned:
     * the supervisor is then taken as not running and no supervisor pid is
     * signalled, since another process may have been given that pid since.
     */
    public async stop(options?: {
        readonly timeoutOverrideMs?: number;
        readonly supervisorHasExited?: boolean;
    }): Promise<QueueStopReport>
    {
        const timeoutOverrideMs = options?.timeoutOverrideMs;

        if (timeoutOverrideMs !== undefined)
        {
            DetachedQueueStopper.assertTimeoutWithinDomain(timeoutOverrideMs);
        }

        const hadInstanceFiles = existsSync(this.pidFile.path) || existsSync(this.statusFile.path);
        const plan = this.planStop(this.pidFile.read(), this.statusFile.read(), options?.supervisorHasExited === true);
        const supervisorPlan = plan.supervisor;

        if (supervisorPlan.action === "skip-unvouched")
        {
            return {
                supervisorPid: supervisorPlan.pid,
                supervisor: { outcome: "not-signalled" },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: plan.statusFile,
            };
        }

        if (supervisorPlan.action === "skip-not-running")
        {
            const report: QueueStopReport = {
                supervisorPid: supervisorPlan.pid,
                supervisor: { outcome: "not-running" },
                workers: await this.stopRemainingWorkers(plan, timeoutOverrideMs),
                cleanedStaleFiles: false,
                statusFile: plan.statusFile,
            };
            const hasRemovedBoth = this.removeInstanceFilesWhenStopped(report);

            return { ...report, cleanedStaleFiles: hadInstanceFiles && hasRemovedBoth };
        }

        const supervisor = await this.terminator.terminate(supervisorPlan.pid, {
            gracefulWaitMs: timeoutOverrideMs ?? this.waitBudgetMs(plan.snapshot),
            mayForceKill: plan.isVouchedFor,
        });

        if (DetachedQueueStopper.hasGone(supervisor) === false)
        {
            return { supervisorPid: supervisorPlan.pid, supervisor: supervisor, workers: [], cleanedStaleFiles: false, statusFile: plan.statusFile };
        }

        // A supervisor that ran its own stop removed its status file once
        // its workers had gone. One still there means it was killed first,
        // kept the file for a worker it could not stop, or found no lock
        // naming it, as a supervisor removes only files its lock vouches
        // for: each recorded worker still alive is then stopped.
        const stoppedItsOwnWorkers = this.statusFile.read().outcome === "missing";
        const report: QueueStopReport = {
            supervisorPid: supervisorPlan.pid,
            supervisor: supervisor,
            workers: stoppedItsOwnWorkers ? [] : await this.stopRemainingWorkers(plan, timeoutOverrideMs),
            cleanedStaleFiles: false,
            statusFile: stoppedItsOwnWorkers ? { standing: "accounted-for" } : plan.statusFile,
        };

        this.removeInstanceFilesWhenStopped(report);

        return report;
    }

    private static assertTimeoutWithinDomain(timeoutOverrideMs: number): void
    {
        // Judged before any signal: a wait that is not a whole number of
        // milliseconds would never end, or end at once.
        if (Number.isSafeInteger(timeoutOverrideMs) === false || timeoutOverrideMs < 1)
        {
            throw new RangeError(
                `timeoutOverrideMs must be a positive safe integer of milliseconds, got ${timeoutOverrideMs}.`
            );
        }
    }

    /**
     * Which pid is the supervisor, whether it may be signalled, and whose
     * workers may be: decided once, from the files as they were before the
     * first signal.
     */
    private planStop(lockPid: number | null, reading: QueueStatusFileReading, supervisorHasExited: boolean): StopPlan
    {
        if (lockPid !== null)
        {
            const snapshot = reading.outcome === "read" && reading.snapshot.pid === lockPid ? reading.snapshot : null;
            const isRunning = supervisorHasExited === false && this.signaller.isAlive(lockPid);

            return {
                supervisor: isRunning ? { action: "signal", pid: lockPid } : { action: "skip-not-running", pid: lockPid },
                snapshot: snapshot,
                isVouchedFor: snapshot !== null && DetachedQueueStopper.isFreshHeartbeat(snapshot),
                statusFile: this.standingBesideLock(lockPid, reading),
            };
        }

        switch (reading.outcome)
        {
            case "missing":
                return {
                    supervisor: { action: "skip-not-running", pid: null },
                    snapshot: null,
                    isVouchedFor: false,
                    statusFile: { standing: "accounted-for" },
                };
            case "unreadable":
                return {
                    supervisor: { action: "skip-not-running", pid: null },
                    snapshot: null,
                    isVouchedFor: false,
                    statusFile: { standing: "unreadable", path: this.statusFile.path, reason: reading.reason },
                };
            case "read":
                return this.planFromStatusFileAlone(reading.snapshot, supervisorHasExited);
        }
    }

    /**
     * With no usable lock, the status file's pid stands for the supervisor.
     * A dead one's workers are stopped as those of any supervisor that
     * crashed, with SIGTERM only, since no lock ties the file to it. A
     * running one is the supervisor only while its heartbeat vouches for
     * it: then it is stopped as one, SIGKILL allowed; otherwise the pid may
     * have been given to another process, so nothing is signalled.
     */
    private planFromStatusFileAlone(snapshot: QueueStatusSnapshot, supervisorHasExited: boolean): StopPlan
    {
        const accountedFor: StatusFileStanding = { standing: "accounted-for" };

        if (supervisorHasExited || this.signaller.isAlive(snapshot.pid) === false)
        {
            return {
                supervisor: { action: "skip-not-running", pid: snapshot.pid },
                snapshot: snapshot,
                isVouchedFor: false,
                statusFile: accountedFor,
            };
        }

        if (DetachedQueueStopper.isFreshHeartbeat(snapshot))
        {
            return { supervisor: { action: "signal", pid: snapshot.pid }, snapshot: snapshot, isVouchedFor: true, statusFile: accountedFor };
        }

        return {
            supervisor: { action: "skip-unvouched", pid: snapshot.pid },
            snapshot: null,
            isVouchedFor: false,
            statusFile: accountedFor,
        };
    }

    private standingBesideLock(lockPid: number, reading: QueueStatusFileReading): StatusFileStanding
    {
        switch (reading.outcome)
        {
            case "missing":
                return { standing: "accounted-for" };
            case "unreadable":
                return { standing: "unreadable", path: this.statusFile.path, reason: reading.reason };
            case "read":
                return reading.snapshot.pid === lockPid
                    ? { standing: "accounted-for" }
                    : { standing: "names-another-supervisor", path: this.statusFile.path, pid: reading.snapshot.pid };
        }
    }

    private static isFreshHeartbeat(snapshot: QueueStatusSnapshot): boolean
    {
        return InstanceHeartbeat.isFresh(snapshot.heartbeatAt, DetachedQueueStopper.HEARTBEAT_FRESHNESS_WINDOW_MS);
    }

    private waitBudgetMs(snapshot: QueueStatusSnapshot | null): number
    {
        return snapshot === null
            ? DetachedQueueStopper.FALLBACK_WAIT_MS
            : snapshot.stopBudgetMs + DetachedQueueStopper.STOP_BUDGET_BUFFER_MS;
    }

    /**
     * Each worker the planned snapshot recorded that is still alive,
     * stopped in parallel, each given `timeoutOverrideMs` when there is
     * one, else the supervisor's recorded stop budget.
     */
    private async stopRemainingWorkers(plan: StopPlan, timeoutOverrideMs: number | undefined): Promise<readonly WorkerStopRecord[]>
    {
        const snapshot = plan.snapshot;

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
                gracefulWaitMs: timeoutOverrideMs ?? snapshot.stopBudgetMs,
                mayForceKill: plan.isVouchedFor,
            }),
        })));
    }

    /**
     * The files go once nothing they name is left running, and answers
     * whether both went. While a worker survives, they stay, so
     * `queue:status` still shows it. A status file that cannot be read
     * stays, and so does the lock beside it, for the operator to look at. A
     * status file naming another supervisor stays, for that supervisor or a
     * later stop, while the lock, whose supervisor has gone, is removed.
     */
    private removeInstanceFilesWhenStopped(report: QueueStopReport): boolean
    {
        const hasEverythingNamedGone = DetachedQueueStopper.hasSupervisorGone(report)
            && report.workers.every((worker) => DetachedQueueStopper.hasGone(worker.termination));

        if (hasEverythingNamedGone === false)
        {
            return false;
        }

        switch (report.statusFile.standing)
        {
            case "accounted-for":
                this.statusFile.remove();
                this.pidFile.remove();

                return true;
            case "names-another-supervisor":
                this.pidFile.remove();

                return false;
            case "unreadable":
                return false;
        }
    }
}
