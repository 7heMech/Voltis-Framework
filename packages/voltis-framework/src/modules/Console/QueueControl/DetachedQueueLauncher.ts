import { closeSync, existsSync } from "node:fs";

import { DetachedQueueStopper } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { DetachedProcessSpawner } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import type { SpawnedDetachedProcess } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import type { ResolvedEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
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
        /** The supervisor exited before every worker was ready, and stopped the ones it had started. */
        readonly outcome: "start-failed";
        /** `null` when the supervisor's exit settled without a usable code. */
        readonly exitCode: number | null;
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
 * All or nothing, as `server:start` is: a supervisor that exits during the
 * start (a worker failed before it was ready, and the supervisor stopped
 * the rest) is reported with its captured output, and one that has not
 * finished starting within {@link START_READINESS_TIMEOUT_MS} is stopped,
 * workers and all. `queue:start` either hands back running workers or
 * leaves nothing behind.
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
        if (existsSync(options.entry.absolutePath) === false)
        {
            return { outcome: "entry-missing", attemptedPath: options.entry.absolutePath };
        }

        const existingPid = this.pidFile.read();

        if (existingPid !== null && this.signaller.isAlive(existingPid))
        {
            // A fast, friendly refusal. A start racing this one is still
            // refused by the supervisor's own check on the lock.
            return { outcome: "already-running", pid: existingPid };
        }

        const captureOffsetBeforeSpawn = this.captureLog.sizeNow();
        const supervisor = this.spawnSupervisor(options.entry, options.startOptions);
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

        const readinessTimeoutMs = options.readinessTimeoutMs ?? DetachedQueueLauncher.START_READINESS_TIMEOUT_MS;
        const readinessDeadline = performance.now() + readinessTimeoutMs;
        let lastSnapshot: QueueStatusSnapshot | null = null;

        for (;;)
        {
            if (supervisorExit.hasSettled)
            {
                return {
                    outcome: "start-failed",
                    exitCode: supervisorExit.code,
                    captureTail: this.captureLog.tailFrom(captureOffsetBeforeSpawn),
                    capturePath: this.captureLog.path,
                };
            }

            const snapshot = this.statusFile.read();

            // Never trust a snapshot from an earlier supervisor: readiness
            // means OUR supervisor reported every one of its workers running.
            if (snapshot !== null && snapshot.pid === supervisor.pid)
            {
                lastSnapshot = snapshot;

                if (snapshot.workers.every((worker) => worker.state === WorkerSlotState.Running))
                {
                    return {
                        outcome: "started",
                        pid: supervisor.pid,
                        workers: snapshot.workers,
                        entryRelativePath: options.entry.relativePath,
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
            totalWorkers: options.startOptions.workers,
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

        supervisor.kill("SIGTERM");

        if (await PromiseSettlement.settledWithin(supervisor.exited, DetachedQueueStopper.FALLBACK_WAIT_MS))
        {
            return true;
        }

        supervisor.kill("SIGKILL");

        return await PromiseSettlement.settledWithin(supervisor.exited, ProcessTerminator.FORCED_KILL_WAIT_MS);
    }
}
