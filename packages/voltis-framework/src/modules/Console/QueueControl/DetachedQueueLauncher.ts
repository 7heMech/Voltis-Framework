import { closeSync } from "node:fs";

import { DetachedQueueStopper, type StatusFileStanding } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { DetachedProcessSpawner } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import type { SpawnedDetachedProcess } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import { EntryResolver, type ResolvedEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import { QueueSupervisor } from "@voltis/modules/Queue/Supervisor/QueueSupervisor";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

export type QueueLaunchReport =
    | { readonly outcome: "entry-missing"; readonly attemptedPath: string }
    | { readonly outcome: "already-running"; readonly pid: number }
    | {
        readonly outcome: "started";
        readonly pid: number;
        readonly workers: readonly WorkerSlotSnapshot[];
        readonly entryRelativePath: string;
        readonly capturePath: string;
    }
    | {
        /**
         * The supervisor exited before every worker was ready. It stops the
         * workers it started as it exits, unless it crashed first.
         */
        readonly outcome: "start-failed";
        /** `null` when the supervisor's exit settled without a usable code. */
        readonly exitCode: number | null;
        /**
         * The pids of workers it started that are still running once the
         * launcher has stopped what it could. Empty when every worker it
         * recorded has gone.
         */
        readonly survivingWorkerPids: readonly number[];
        /**
         * What the stop found at the status file the supervisor left.
         * `accounted-for` when every worker the file records was checked,
         * or when the supervisor never took the lock and so started no
         * worker. Anything else means the workers it records could not be
         * found, so `survivingWorkerPids` may be missing some.
         */
        readonly statusFile: StatusFileStanding;
        readonly captureTail: string;
        readonly capturePath: string;
    }
    | {
        readonly outcome: "readiness-timed-out";
        readonly waitedMs: number;
        readonly readyWorkers: number;
        readonly totalWorkers: number;
        /** Whether the teardown confirmed the supervisor and every worker gone. */
        readonly stoppedEverything: boolean;
        readonly captureTail: string;
        readonly capturePath: string;
    };

/** What the launcher found after a supervisor exited during the start. */
type WorkersLeftBehind = {
    readonly survivingWorkerPids: readonly number[];
    readonly statusFile: StatusFileStanding;
};

export type DetachedQueueLauncherOptions = {
    readonly basePath: string;
    readonly pidFile?: QueuePidFile;
    readonly statusFile?: QueueStatusFile;
    readonly signaller?: ProcessSignaller;
    readonly spawner?: DetachedProcessSpawner;
    readonly captureLog?: QueueCaptureLog;
};

/**
 * The `queue:start` engine: spawn the supervisor detached, from the app's
 * entry, wait until its status file shows every worker taking jobs, and
 * report a checklist-ready result.
 *
 * Something other than a regular file at the lock's or the status file's
 * path, such as a directory, is refused with `QueueInstanceFileError`
 * before anything is spawned, since a supervisor could not write there.
 *
 * All or nothing, as `server:start` is: a supervisor that exits during the
 * start (a worker failed before it was ready, and the supervisor stopped
 * the rest) is reported with its captured output, and one that has not
 * finished starting within {@link START_READINESS_TIMEOUT_MS} is stopped,
 * workers and all. `queue:start` either hands back running workers or
 * stops what it started, and checks that it has: a worker the supervisor
 * recorded that is still running is stopped, and one that cannot be is
 * named in the report. A status file that cannot be read, or that names
 * another supervisor, is named in the report too, since the workers it
 * would record could not be checked, and the report then never says that
 * nothing is left running.
 *
 * The check covers every worker the supervisor recorded in its status
 * file. A worker it had started but not yet recorded, when it crashed,
 * cannot be found; such a worker stops itself once it finds its
 * supervisor gone.
 */
export class DetachedQueueLauncher
{
    public static readonly displayName: string = "DetachedQueueLauncher";

    /**
     * Generous by design: every worker boots the app, compiling the
     * dependency map on a cold start, and opens its lease thread's
     * connection before it is ready. A supervisor that exits fails the wait
     * at once regardless of the budget.
     */
    public static readonly START_READINESS_TIMEOUT_MS: number = 60_000;

    private static readonly READINESS_POLL_INTERVAL_MS: number = 150;

    private readonly basePath: string;
    private readonly pidFile: QueuePidFile;
    private readonly statusFile: QueueStatusFile;
    private readonly signaller: ProcessSignaller;
    private readonly spawner: DetachedProcessSpawner;
    private readonly captureLog: QueueCaptureLog;

    public constructor(options: DetachedQueueLauncherOptions)
    {
        this.basePath = options.basePath;
        this.pidFile = options.pidFile ?? new QueuePidFile(options.basePath);
        this.statusFile = options.statusFile ?? new QueueStatusFile(options.basePath);
        this.signaller = options.signaller ?? new ProcessSignaller();
        this.spawner = options.spawner ?? new DetachedProcessSpawner();
        this.captureLog = options.captureLog ?? new QueueCaptureLog(options.basePath);
    }

    public async launch(options: {
        readonly entry: ResolvedEntry;
        readonly startOptions: QueueStartOptions;
        readonly readinessTimeoutMs?: number;
    }): Promise<QueueLaunchReport>
    {
        if (EntryResolver.isRunnableFile(options.entry.absolutePath) === false)
        {
            return { outcome: "entry-missing", attemptedPath: options.entry.absolutePath };
        }

        // Something other than a file at either instance file's path, such
        // as a directory, would fail the supervisor at its first write,
        // after the spawn: it is refused here, before anything is spawned.
        this.pidFile.assertPathHoldsAFileOrNothing();
        this.statusFile.assertPathHoldsAFileOrNothing();

        const existingPid = this.pidFile.read();

        if (existingPid !== null && this.signaller.isAlive(existingPid))
        {
            // A fast, friendly refusal. A start racing this one is still
            // refused by the supervisor's own check on the lock.
            return { outcome: "already-running", pid: existingPid };
        }

        const readinessTimeoutMs = options.readinessTimeoutMs ?? DetachedQueueLauncher.START_READINESS_TIMEOUT_MS;

        // Judged before the spawn: a window that is not a whole number of
        // milliseconds would never end the wait, or end it at once.
        if (Number.isSafeInteger(readinessTimeoutMs) === false
            || readinessTimeoutMs < 0
            || readinessTimeoutMs > PromiseSettlement.MAX_WINDOW_MS)
        {
            throw new RangeError(
                `readinessTimeoutMs must be a whole number of milliseconds from 0 to ${PromiseSettlement.MAX_WINDOW_MS}, ` +
                `got ${readinessTimeoutMs}.`
            );
        }

        const captureOffsetBeforeSpawn = this.captureLog.sizeNow();
        const supervisor = this.spawnSupervisor(options.entry, options.startOptions);

        try
        {
            return await this.awaitReadiness(supervisor, options.entry, options.startOptions, readinessTimeoutMs, captureOffsetBeforeSpawn);
        }
        catch (readinessError)
        {
            // An instance file that cannot be read (a directory made at its
            // path after the checks above, say) throws here, after the
            // spawn: the supervisor is stopped through its process handle,
            // which needs no file, so a failed start never leaves one running.
            await this.stopThroughHandle(supervisor);

            throw readinessError;
        }
    }

    /**
     * Waits for the supervisor just spawned to report every worker running,
     * or to exit, or for the readiness window to end, and stops what it
     * started unless every worker became ready.
     */
    private async awaitReadiness(
        supervisor: SpawnedDetachedProcess,
        entry: ResolvedEntry,
        startOptions: QueueStartOptions,
        readinessTimeoutMs: number,
        captureOffsetBeforeSpawn: number
    ): Promise<QueueLaunchReport>
    {
        const supervisorExit: { hasSettled: boolean; code: number | null } = { hasSettled: false, code: null };

        supervisor.exited.then(
            (exitCode) =>
            {
                supervisorExit.hasSettled = true;
                supervisorExit.code = exitCode;
            },
            () =>
            {
                // The exit is still the fact that matters; a rejection
                // only means the code is unknown, recorded as null.
                supervisorExit.hasSettled = true;
                supervisorExit.code = null;
            }
        );

        const readinessDeadline = performance.now() + readinessTimeoutMs;
        let lastSnapshot: QueueStatusSnapshot | null = null;

        for (;;)
        {
            if (supervisorExit.hasSettled)
            {
                const workersLeftBehind = await this.stopWorkersLeftBehind(supervisor.pid, lastSnapshot);

                return {
                    outcome: "start-failed",
                    exitCode: supervisorExit.code,
                    survivingWorkerPids: workersLeftBehind.survivingWorkerPids,
                    statusFile: workersLeftBehind.statusFile,
                    captureTail: this.captureLog.tailFrom(captureOffsetBeforeSpawn),
                    capturePath: this.captureLog.path,
                };
            }

            const statusReading = this.statusFile.read();

            // Never trust a snapshot from an earlier supervisor: readiness
            // means OUR supervisor reported every one of its workers running.
            // A file that cannot be read is no snapshot, and the wait goes
            // on to the supervisor's next write.
            if (statusReading.outcome === "read" && statusReading.snapshot.pid === supervisor.pid)
            {
                const snapshot = statusReading.snapshot;

                lastSnapshot = snapshot;

                if (snapshot.workers.every((worker) => worker.state === WorkerSlotState.Running))
                {
                    return {
                        outcome: "started",
                        pid: supervisor.pid,
                        workers: snapshot.workers,
                        entryRelativePath: entry.relativePath,
                        capturePath: this.captureLog.path,
                    };
                }
            }

            if (performance.now() >= readinessDeadline)
            {
                break;
            }

            await Bun.sleep(DetachedQueueLauncher.READINESS_POLL_INTERVAL_MS);
        }

        const stoppedEverything = await this.stopUnreadySupervisor(supervisor);

        return {
            outcome: "readiness-timed-out",
            waitedMs: readinessTimeoutMs,
            readyWorkers: lastSnapshot?.workers.filter((worker) => worker.state === WorkerSlotState.Running).length ?? 0,
            totalWorkers: startOptions.workers,
            stoppedEverything: stoppedEverything,
            captureTail: this.captureLog.tailFrom(captureOffsetBeforeSpawn),
            capturePath: this.captureLog.path,
        };
    }

    private spawnSupervisor(entry: ResolvedEntry, startOptions: QueueStartOptions): SpawnedDetachedProcess
    {
        const captureFileDescriptor = this.captureLog.openForAppend();

        let supervisor: SpawnedDetachedProcess;

        try
        {
            supervisor = this.spawner.spawn({
                argumentVector: [
                    process.execPath,
                    entry.absolutePath,
                    "queue:start",
                    "--supervise",
                    "--no-ansi",
                    `--workers=${startOptions.workers}`,
                    ...QueueSupervisor.workerFlagsOf(startOptions),
                ],
                workingDirectory: this.basePath,
                stdioFileDescriptor: captureFileDescriptor,
            });
        }
        finally
        {
            // The child duplicates the fd at spawn time; the parent's own
            // copy is closed on every path so a failed spawn cannot leak it.
            closeSync(captureFileDescriptor);
        }

        supervisor.unref();

        return supervisor;
    }

    /**
     * After a supervisor exited during the start: a supervisor that stopped
     * its workers removed its files, while one that crashed, or could not
     * stop a worker, left them, and `queue:stop`'s engine then stops each
     * worker they record that is still running. The pids are also checked
     * against the last snapshot read while waiting, in case the files went
     * while a worker it named still runs. Answers the pids still running,
     * and what the stop found at the status file: one it could not read, or
     * one naming another supervisor, leaves the workers it would record
     * unchecked.
     */
    private async stopWorkersLeftBehind(
        supervisorPid: number,
        lastSnapshot: QueueStatusSnapshot | null
    ): Promise<WorkersLeftBehind>
    {
        const survivingWorkerPids = new Set<number>();

        // A supervisor that never took the lock started no worker, so there
        // is nothing in the files for this start to check.
        const stopReport = this.pidFile.read() === supervisorPid
            ? await new DetachedQueueStopper({
                basePath: this.basePath,
                pidFile: this.pidFile,
                statusFile: this.statusFile,
                signaller: this.signaller,
            }).stop({ supervisorHasExited: true })
            : null;

        for (const worker of stopReport?.workers ?? [])
        {
            if (DetachedQueueStopper.hasGone(worker.termination) === false)
            {
                survivingWorkerPids.add(worker.pid);
            }
        }

        for (const worker of lastSnapshot?.workers ?? [])
        {
            if (worker.pid !== null && this.signaller.isAlive(worker.pid))
            {
                survivingWorkerPids.add(worker.pid);
            }
        }

        return {
            survivingWorkerPids: [...survivingWorkerPids],
            statusFile: stopReport === null ? { standing: "accounted-for" } : stopReport.statusFile,
        };
    }

    /**
     * Stops a supervisor whose workers did not all become ready in time,
     * through `queue:stop`'s own engine once it holds the lock, which also
     * reaches any worker it leaves behind. A supervisor that has not yet
     * written the lock has started no worker, and is stopped through its
     * process handle. True when nothing is left running.
     */
    private async stopUnreadySupervisor(supervisor: SpawnedDetachedProcess): Promise<boolean>
    {
        if (this.pidFile.read() === supervisor.pid)
        {
            const report = await new DetachedQueueStopper({
                basePath: this.basePath,
                pidFile: this.pidFile,
                statusFile: this.statusFile,
                signaller: this.signaller,
            }).stop();

            return DetachedQueueStopper.isFullyStopped(report);
        }

        return await this.stopThroughHandle(supervisor);
    }

    /**
     * SIGTERM to the supervisor's process handle, then SIGKILL once the
     * fallback wait has passed. A supervisor stopped this way stops the
     * workers it started as it exits, unless it is SIGKILLed, when they stop
     * themselves once its IPC channel closes. True once it has exited.
     */
    private async stopThroughHandle(supervisor: SpawnedDetachedProcess): Promise<boolean>
    {
        supervisor.kill("SIGTERM");

        if (await PromiseSettlement.settledWithin(supervisor.exited, DetachedQueueStopper.FALLBACK_WAIT_MS))
        {
            return true;
        }

        supervisor.kill("SIGKILL");

        return await PromiseSettlement.settledWithin(supervisor.exited, ProcessTerminator.FORCED_KILL_WAIT_MS);
    }
}
