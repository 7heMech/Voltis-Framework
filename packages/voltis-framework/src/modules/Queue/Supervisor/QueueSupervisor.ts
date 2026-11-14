import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import type { ChannelLogger } from "@voltis/modules/Logging/ChannelLogger";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import { RestartPolicy } from "@voltis/modules/Queue/Supervisor/RestartPolicy";
import { WorkerMessageProtocol } from "@voltis/modules/Queue/Supervisor/WorkerMessageProtocol";
import { WorkerSpawner } from "@voltis/modules/Queue/Supervisor/WorkerSpawner";
import type { SpawnedWorkerProcess, WorkerProcessExit } from "@voltis/modules/Queue/Supervisor/WorkerSpawner";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import type { QueueStatusSnapshot, WorkerExitRecord } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

export type QueueSupervisorOptions = {
    readonly basePath: string;

    /** The entry file each worker is started from: the one the supervisor itself runs from. */
    readonly entryPath: string;

    readonly startOptions: QueueStartOptions;
    readonly pidFile?: QueuePidFile;
    readonly statusFile?: QueueStatusFile;
    readonly signaller?: ProcessSignaller;
    readonly spawner?: WorkerSpawner;
};

/** Why the supervisor stopped: asked to, or because its start failed. */
type SupervisorEnding = "stopped" | "start-failed";

/** One worker slot, and the worker in it now. */
type SupervisedSlot = {
    readonly slot: number;
    readonly policy: RestartPolicy;

    /** Counts the workers started in the slot, so a late event from one it replaced is ignored. */
    generation: number;

    worker: SpawnedWorkerProcess | null;
    state: WorkerSlotState;

    /**
     * How many replacement workers have been started in the slot, after a
     * recycle or a crash. A replacement whose spawn threw never started, so
     * it is not counted.
     */
    restarts: number;
    restartTimer: ReturnType<typeof setTimeout> | null;
    restartsAt: string | null;
    lastExit: WorkerExitRecord | null;

    /** What the slot's current worker reported its stop may take, or `null` before it has. */
    stopBudgetMs: number | null;
};

/**
 * The detached process `queue:start` runs: it keeps N `queue:work`
 * workers running, each an OS process with an IPC channel back to it, and
 * records them in `storage/framework/queue.pid` and `queue.status.json`.
 * It runs without booting the app, so it holds no database connection and
 * needs neither the env nor the config: each worker boots the app itself.
 *
 * - **Starting** is all or nothing: a worker that exits before its slot's
 *   first `ready` stops the others, and the supervisor exits with code 1,
 *   which `queue:start` reports with the captured output.
 * - **Restarts** follow {@link RestartPolicy}: a planned recycle is
 *   replaced at once, and a crash after a backoff, so a slot is never
 *   abandoned. A worker its own lease thread killed past a job's deadline
 *   is a crash here.
 * - **Stopping**, on SIGTERM or SIGINT, as `queue:stop` sends: every
 *   worker gets SIGTERM, which drains it, and they are waited for up to
 *   the longest stop budget any of them reported (a fallback budget for a
 *   worker that has not reported one), then SIGKILLed. Any SIGTERM or
 *   SIGINT arriving inside {@link DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS} of
 *   the last one acted on is taken for a copy of it and ignored, and a
 *   later signal is passed on to the workers as their own second signal,
 *   which stops their running jobs at once.
 *
 * A worker whose supervisor is killed hears its IPC channel close and
 * stops itself (see `WorkerReporter`), so no worker outlives its
 * supervisor for longer than its own stop.
 */
export class QueueSupervisor
{
    public static readonly displayName: string = "QueueSupervisor";

    /**
     * How often the status file is rewritten when nothing changes, so its
     * heartbeat shows the supervisor is alive. Public because `queue:stop`
     * and `queue:status` judge a snapshot's freshness from it.
     */
    public static readonly HEARTBEAT_INTERVAL_MS: number = 10_000;

    /**
     * Any SIGTERM or SIGINT arriving inside this window of the last one
     * acted on counts as a copy of it, as for an application: one `kill` of
     * the supervisor's process group, or one press of Ctrl+C in a terminal
     * running it, can deliver a signal more than once.
     */
    private static readonly DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS: number = 500;

    /** How much of a message the supervisor could not read goes into its log line. */
    private static readonly MAXIMUM_LOGGED_MESSAGE_CODE_POINTS: number = 500;

    private readonly pidFile: QueuePidFile;
    private readonly statusFile: QueueStatusFile;
    private readonly signaller: ProcessSignaller;
    private readonly spawner: WorkerSpawner;
    private readonly slots: readonly SupervisedSlot[];

    /** Settles with why the supervisor stopped, once every worker has gone. */
    private readonly finished: PromiseWithResolvers<SupervisorEnding> = Promise.withResolvers<SupervisorEnding>();

    private startedAtIso: string | null = null;
    private stopRequest: SupervisorEnding | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    /** How many status writes in a row have failed, so a failure is logged in full once, and its recovery noted. */
    private consecutiveStatusWriteFailures: number = 0;

    /**
     * Set once the supervisor has written its last status: as it starts
     * removing its files, once every worker has gone, or after the write
     * that records the workers it could not stop, whose files it keeps. A
     * worker's exit is still heard after that, since its exit promise
     * settles before its exit callback runs, and writing the status then
     * would leave a file naming a supervisor that has gone, or change the
     * one it kept.
     */
    private hasWrittenLastStatus: boolean = false;
    private hasEveryWorkerBeenReady: boolean = false;
    /** When the last signal acted on arrived, or `null` before the first. */
    private lastSignalAtMs: number | null = null;
    private boundSignalListeners: ReadonlyArray<{
        readonly signalName: "SIGTERM" | "SIGINT";
        readonly listener: () => void;
    }> = [];

    public constructor(private readonly options: QueueSupervisorOptions)
    {
        this.pidFile = options.pidFile ?? new QueuePidFile(options.basePath);
        this.statusFile = options.statusFile ?? new QueueStatusFile(options.basePath);
        this.signaller = options.signaller ?? new ProcessSignaller();
        this.spawner = options.spawner ?? new WorkerSpawner();
        this.slots = Array.from({ length: options.startOptions.workers }, (_, index): SupervisedSlot => ({
            slot: index + 1,
            policy: new RestartPolicy(),
            generation: 0,
            worker: null,
            state: WorkerSlotState.Starting,
            restarts: 0,
            restartTimer: null,
            restartsAt: null,
            lastExit: null,
            stopBudgetMs: null,
        }));
    }

    /**
     * The supervisor's whole life, in the process `queue:start` spawned:
     *
     * - claims the lock (`queue.pid`) and writes the first status, or
     *   refuses when another supervisor already runs from this directory;
     * - binds SIGTERM and SIGINT, and starts the heartbeat;
     * - starts a worker in every slot;
     * - keeps them running until it is stopped: the exit and message
     *   callbacks mark workers ready, replace a recycled one and restart a
     *   crashed one, while this method waits on {@link finished};
     * - once it has stopped every worker, unbinds the signals, stops the
     *   heartbeat and removes its files; a worker that survived even
     *   SIGKILL keeps the files, so `queue:status` still shows it and
     *   `queue:stop` and `queue:start` still find it.
     *
     * Resolves with the exit code: 0 once it was asked to stop and every
     * worker has gone, 1 when a worker failed before it was ready, a worker
     * could not be stopped, or another supervisor already runs from this
     * directory.
     */
    public async run(): Promise<number>
    {
        if (this.startedAtIso !== null)
        {
            throw new Error("A queue supervisor runs once.");
        }

        this.startedAtIso = QueueSupervisor.nowIso();

        if (this.anotherSupervisorRuns())
        {
            return ExitCode.Failure;
        }

        this.pidFile.write(process.pid);

        try
        {
            this.statusFile.write(this.composeSnapshot());
        }
        catch (statusWriteError)
        {
            this.pidFile.remove();

            throw statusWriteError;
        }

        this.bindSignalListeners();
        this.heartbeatTimer = setInterval(() => this.writeStatus(), QueueSupervisor.HEARTBEAT_INTERVAL_MS);
        this.heartbeatTimer.unref();

        this.channel().info(`The queue supervisor is starting ${this.slots.length} worker(s).`, {
            supervisor: process.pid,
            entry: this.options.entryPath,
        });

        for (const slot of this.slots)
        {
            this.startWorker(slot, { isReplacement: false });
        }

        const ending = await this.finished.promise;

        this.detachSignalListeners();
        this.stopHeartbeat();

        const survivingWorkerPids = this.slots.flatMap((slot) => slot.worker === null ? [] : [slot.worker.pid]);

        if (survivingWorkerPids.length > 0)
        {
            this.writeStatus();
            this.hasWrittenLastStatus = true;
            this.channel().error(
                `The queue supervisor stopped, but ${survivingWorkerPids.length} worker(s) did not exit even after ` +
                "SIGKILL. Its files are kept, so queue:status still shows them, and queue:stop tries them again.",
                { pids: survivingWorkerPids }
            );

            return ExitCode.Failure;
        }

        this.hasWrittenLastStatus = true;
        this.removeInstanceFiles();

        if (ending === "start-failed")
        {
            this.channel().error("The queue supervisor stopped, because a worker failed before it was ready.");

            return ExitCode.Failure;
        }

        this.channel().info("The queue supervisor stopped.");

        return ExitCode.Success;
    }

    private static nowIso(): string
    {
        // An explicit precision, because the supervisor runs without the
        // config the default precision is read from.
        return Clock.now().toIso({ precision: IsoPrecision.Milliseconds });
    }

    private static describeExit(exit: WorkerProcessExit): string
    {
        if (exit.code !== null)
        {
            return `exited with code ${exit.code}`;
        }

        if (exit.signal !== null)
        {
            return `was ended by ${exit.signal}`;
        }

        return "could not be started";
    }

    private static describeFailure(failure: unknown): string
    {
        return ThrownValueDescriber.messageOf(failure);
    }

    /**
     * A message the supervisor could not read, as JSON, for its log line. It
     * comes from another process, so control characters are removed and it
     * is cut to {@link MAXIMUM_LOGGED_MESSAGE_CODE_POINTS}, counted in code
     * points so a cut never splits a character.
     */
    private static describeUnreadMessage(rawMessage: unknown): string
    {
        const sanitisedMessage = ControlCharacterSanitiser.sanitise(JSON.stringify(rawMessage) ?? String(rawMessage));
        const codePoints = Array.from(sanitisedMessage);

        if (codePoints.length <= QueueSupervisor.MAXIMUM_LOGGED_MESSAGE_CODE_POINTS)
        {
            return sanitisedMessage;
        }

        return `${codePoints.slice(0, QueueSupervisor.MAXIMUM_LOGGED_MESSAGE_CODE_POINTS).join("")}…`;
    }

    private channel(): ChannelLogger
    {
        return log().channel("Queue");
    }

    /**
     * The lock names a live process other than this one: `queue:start`
     * refuses a second instance before it spawns one, and this catches two
     * starts racing past that check. A lock naming a dead process is a
     * supervisor that was killed or crashed, and is taken over.
     */
    private anotherSupervisorRuns(): boolean
    {
        const recordedPid = this.pidFile.read();

        if (recordedPid === null || recordedPid === process.pid)
        {
            return false;
        }

        if (this.signaller.isAlive(recordedPid))
        {
            this.channel().error(
                `Another queue supervisor (pid ${recordedPid}) already runs from this directory, so this one exits.`,
                { lock: this.pidFile.path }
            );

            return true;
        }

        this.channel().warn(
            `The queue supervisor lock named pid ${recordedPid}, which is no longer running, so the supervisor ` +
            "before this one was killed or crashed. The lock is taken over.",
            { lock: this.pidFile.path }
        );

        return false;
    }

    /**
     * Starts no worker once a stop has begun: a worker that failed to spawn
     * can fail the start while `run()` is still starting the other slots.
     * A replacement, for a worker that recycled or crashed, is counted in
     * the slot's restarts only once it has been spawned.
     */
    private startWorker(slot: SupervisedSlot, start: { readonly isReplacement: boolean }): void
    {
        if (this.stopRequest !== null)
        {
            return;
        }

        slot.generation += 1;

        const generation = slot.generation;

        slot.policy.recordStarted();
        slot.restartTimer = null;
        slot.restartsAt = null;
        slot.stopBudgetMs = null;

        let worker: SpawnedWorkerProcess;

        try
        {
            worker = this.spawner.spawn({
                argumentVector: this.workerArgumentVector(),
                workingDirectory: this.options.basePath,
                onMessage: (message) => this.hearWorker(slot, generation, message),
                onExit: (exit) => this.handleWorkerExit(slot, generation, exit),
            });
        }
        catch (spawnError)
        {
            this.channel().error(`Worker ${slot.slot} could not be started.`, {
                reason: QueueSupervisor.describeFailure(spawnError),
            });
            
            this.handleWorkerExit(slot, generation, { code: null, signal: null });

            return;
        }

        slot.worker = worker;
        slot.state = WorkerSlotState.Starting;

        if (start.isReplacement)
        {
            slot.restarts += 1;
        }

        this.channel().debug(`Worker ${slot.slot} was started.`, { pid: worker.pid });
        this.writeStatus();
    }

    /**
     * The `queue:work` options each worker is started with, from what
     * `queue:start` was given: the ones `queue:start` takes to pass on.
     */
    public static workerFlagsOf(startOptions: QueueStartOptions): readonly string[]
    {
        const workerFlags: string[] = [];

        if (startOptions.connection !== null)
        {
            workerFlags.push(`--connection=${startOptions.connection}`);
        }

        if (startOptions.queues !== null)
        {
            workerFlags.push(`--queue=${startOptions.queues}`);
        }

        if (startOptions.maxJobs !== null)
        {
            workerFlags.push(`--max-jobs=${startOptions.maxJobs}`);
        }

        if (startOptions.maxSeconds !== null)
        {
            workerFlags.push(`--max-seconds=${startOptions.maxSeconds}`);
        }

        return workerFlags;
    }

    /** `queue:work`, detached, with the options `queue:start` was given. */
    private workerArgumentVector(): readonly string[]
    {
        return [
            process.execPath,
            this.options.entryPath,
            "queue:work",
            "--detached",
            "--no-ansi",
            ...QueueSupervisor.workerFlagsOf(this.options.startOptions),
        ];
    }

    private hearWorker(slot: SupervisedSlot, generation: number, rawMessage: unknown): void
    {
        if (generation !== slot.generation || slot.state !== WorkerSlotState.Starting)
        {
            return;
        }

        const message = WorkerMessageProtocol.read(rawMessage);

        if (message === null)
        {
            this.channel().warn(
                `Worker ${slot.slot} sent a message the supervisor does not understand, so it was ignored. A worker ` +
                "reports { type: \"ready\", stopBudgetMs } once it is taking jobs, with a stop budget in whole " +
                `milliseconds from 1 to ${WorkerStopBudget.MAXIMUM_MS}; a worker from another version of Voltis ` +
                "may send something else. If this was its ready report, the worker stays 'starting', so the " +
                "supervisor never counts it as taking jobs, and queue:start fails once its readiness wait runs out.",
                { pid: slot.worker?.pid ?? null, message: QueueSupervisor.describeUnreadMessage(rawMessage) }
            );

            return;
        }

        slot.state = WorkerSlotState.Running;
        slot.stopBudgetMs = message.stopBudgetMs;
        slot.policy.recordReady();
        this.channel().info(`Worker ${slot.slot} is taking jobs.`, { pid: slot.worker?.pid ?? null });

        if (this.hasEveryWorkerBeenReady === false && this.slots.every((each) => each.policy.isPastStart))
        {
            this.hasEveryWorkerBeenReady = true;
            this.channel().info("Every queue worker is taking jobs.");
        }

        this.writeStatus();
    }

    private handleWorkerExit(slot: SupervisedSlot, generation: number, exit: WorkerProcessExit): void
    {
        if (generation !== slot.generation)
        {
            return;
        }

        const exitedPid = slot.worker?.pid ?? null;

        slot.worker = null;
        slot.lastExit = { code: exit.code, signal: exit.signal, at: QueueSupervisor.nowIso() };

        if (this.stopRequest !== null)
        {
            slot.state = WorkerSlotState.Stopped;
            this.channel().info(`Worker ${slot.slot} stopped: it ${QueueSupervisor.describeExit(exit)}.`, {
                pid: exitedPid,
            });
            this.writeStatus();

            return;
        }

        const decision = slot.policy.decideAfterExit(exit);
        const logContext = { pid: exitedPid, code: exit.code, signal: exit.signal };

        switch (decision.action)
        {
            case "fail-start":
                slot.state = WorkerSlotState.Stopped;
                this.channel().error(
                    `Worker ${slot.slot} ${QueueSupervisor.describeExit(exit)} before it was ready, so the queue ` +
                    "workers could not start, and the other workers are stopped.",
                    logContext
                );
                void this.stopAllWorkers("start-failed");

                return;
            case "replace-now":
                this.channel().info(`Worker ${slot.slot} recycled itself as planned, and is replaced.`, logContext);
                this.startWorker(slot, { isReplacement: true });

                return;
            case "restart-after":
                this.scheduleRestart(slot, decision.delayMs, exit, logContext);

                return;
        }
    }

    private scheduleRestart(
        slot: SupervisedSlot,
        delayMs: number,
        exit: WorkerProcessExit,
        logContext: Readonly<Record<string, unknown>>
    ): void
    {
        slot.state = WorkerSlotState.Failing;
        slot.restartsAt = Clock.now().plus(Duration.ofMilliseconds(delayMs)).toIso({ precision: IsoPrecision.Milliseconds });
        slot.restartTimer = setTimeout(() =>
        {
            this.startWorker(slot, { isReplacement: true });
        }, delayMs);

        this.channel().warn(
            `Worker ${slot.slot} ${QueueSupervisor.describeExit(exit)}, so it is restarted in ${delayMs} ms.`,
            logContext
        );
        
        this.writeStatus();
    }

    /**
     * Stops every worker and settles {@link finished} once they have all
     * gone: SIGTERM to each, a wait of up to the longest stop budget they
     * reported, then SIGKILL for any still running. Never rejects.
     */
    private async stopAllWorkers(ending: SupervisorEnding): Promise<void>
    {
        if (this.stopRequest !== null)
        {
            return;
        }

        this.stopRequest = ending;

        const runningWorkers: Array<{ readonly slot: SupervisedSlot; readonly worker: SpawnedWorkerProcess }> = [];

        for (const slot of this.slots)
        {
            if (slot.restartTimer !== null)
            {
                clearTimeout(slot.restartTimer);
                slot.restartTimer = null;
                slot.restartsAt = null;
            }

            if (slot.worker === null)
            {
                slot.state = WorkerSlotState.Stopped;

                continue;
            }

            slot.state = WorkerSlotState.Stopping;
            runningWorkers.push({ slot: slot, worker: slot.worker });
            this.signalWorker(slot.slot, slot.worker, "SIGTERM");
        }

        const stopBudgetMs = this.longestWorkerStopBudgetMs(runningWorkers.map((running) => running.slot));

        // With no worker running (a start whose first spawn failed, or a
        // stop while every slot waits to restart) there is nothing to stop,
        // so no line says the supervisor is stopping workers.
        if (runningWorkers.length > 0)
        {
            this.channel().info(`Stopping ${runningWorkers.length} queue worker(s).`, { stopBudgetMs: stopBudgetMs });
        }

        this.writeStatus();

        const stopped = await Promise.all(runningWorkers.map(async (running) =>
            await PromiseSettlement.settledWithin(running.worker.exited, stopBudgetMs)
        ));
        const survivors = runningWorkers.filter((_, index) => stopped[index] === false);

        for (const survivor of survivors)
        {
            this.channel().warn(
                `Worker ${survivor.slot.slot} did not stop within ${stopBudgetMs} ms, so it is killed.`,
                { pid: survivor.worker.pid }
            );
            this.signalWorker(survivor.slot.slot, survivor.worker, "SIGKILL");
        }

        await Promise.all(survivors.map(async (survivor) =>
            await PromiseSettlement.settledWithin(survivor.worker.exited, ProcessTerminator.FORCED_KILL_WAIT_MS)
        ));

        this.finished.resolve(ending);
    }

    private signalWorker(slotNumber: number, worker: SpawnedWorkerProcess, signalName: "SIGTERM" | "SIGKILL"): void
    {
        try
        {
            worker.signal(signalName);
        }
        catch (signalError)
        {
            this.channel().warn(`Worker ${slotNumber} could not be sent ${signalName}.`, {
                pid: worker.pid,
                reason: QueueSupervisor.describeFailure(signalError),
            });
        }
    }

    /** What each slot's worker reported, or the fallback for one that has not reported yet. */
    private longestWorkerStopBudgetMs(slots: readonly SupervisedSlot[]): number
    {
        return slots.reduce(
            (longestMs, slot) => Math.max(longestMs, slot.stopBudgetMs ?? WorkerStopBudget.FALLBACK_MS),
            0
        );
    }

    private bindSignalListeners(): void
    {
        const terminationListener = (): void => this.stopWorkersOnSignal("SIGTERM");
        const interruptListener = (): void => this.stopWorkersOnSignal("SIGINT");

        process.on("SIGTERM", terminationListener);
        process.on("SIGINT", interruptListener);

        this.boundSignalListeners = [
            { signalName: "SIGTERM", listener: terminationListener },
            { signalName: "SIGINT", listener: interruptListener },
        ];
    }

    private detachSignalListeners(): void
    {
        for (const { signalName, listener } of this.boundSignalListeners)
        {
            process.off(signalName, listener);
        }

        this.boundSignalListeners = [];
    }

    /**
     * The first SIGTERM or SIGINT stops every worker, letting each drain its
     * running job. A later one is passed on to each worker still running as
     * SIGTERM, which is that worker's own second signal: it stops its running
     * job at once. Any SIGTERM or SIGINT arriving inside
     * {@link DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS} of the last one acted on,
     * whichever of the two it is, is taken for a copy of it and ignored.
     */
    private stopWorkersOnSignal(signalName: "SIGTERM" | "SIGINT"): void
    {
        const nowMs = performance.now();
        const lastSignalAtMs = this.lastSignalAtMs;

        if (lastSignalAtMs !== null && nowMs - lastSignalAtMs < QueueSupervisor.DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS)
        {
            return;
        }

        this.lastSignalAtMs = nowMs;

        if (lastSignalAtMs === null)
        {
            this.channel().info(`Received ${signalName}, so the queue workers are stopped once their running jobs finish.`);
            void this.stopAllWorkers("stopped");

            return;
        }

        this.channel().warn(
            `Received ${signalName} again, so each queue worker is told to stop its running job now.`
        );

        for (const slot of this.slots)
        {
            if (slot.worker !== null)
            {
                this.signalWorker(slot.slot, slot.worker, "SIGTERM");
            }
        }
    }

    private composeSnapshot(): QueueStatusSnapshot
    {
        const stopBudgetMs = Math.min(
            this.longestWorkerStopBudgetMs(this.slots) + ProcessTerminator.FORCED_KILL_WAIT_MS,
            WorkerStopBudget.MAXIMUM_MS
        );

        return {
            pid: process.pid,
            // run() assigns it before the first snapshot is composed.
            startedAt: this.startedAtIso!,
            heartbeatAt: QueueSupervisor.nowIso(),
            entry: this.options.entryPath,
            stopBudgetMs: stopBudgetMs,
            startOptions: this.options.startOptions,
            workers: this.slots.map((slot) => ({
                slot: slot.slot,
                pid: slot.worker?.pid ?? null,
                state: slot.state,
                restarts: slot.restarts,
                restartsAt: slot.restartsAt,
                lastExit: slot.lastExit,
            })),
        };
    }

    /**
     * The first failure in a row is logged at warn, with what it breaks, and
     * the rest at debug, so a full disk cannot flood the capture log on every
     * heartbeat; the first write that succeeds after them is logged at info.
     * A snapshot that stops updating also shows itself through its
     * heartbeat's age.
     */
    private writeStatus(): void
    {
        if (this.hasWrittenLastStatus)
        {
            return;
        }

        try
        {
            this.statusFile.write(this.composeSnapshot());
        }
        catch (statusWriteError)
        {
            this.reportStatusWriteFailure(statusWriteError);

            return;
        }

        if (this.consecutiveStatusWriteFailures > 0)
        {
            this.channel().info(
                `The queue supervisor can write its status file again, after ${this.consecutiveStatusWriteFailures} ` +
                "failed write(s) in a row, so queue:status, queue:stop and queue:start see the workers' current state again.",
                { statusFile: this.statusFile.path }
            );
            this.consecutiveStatusWriteFailures = 0;
        }
    }

    private reportStatusWriteFailure(statusWriteError: unknown): void
    {
        this.consecutiveStatusWriteFailures += 1;

        const context = {
            statusFile: this.statusFile.path,
            reason: QueueSupervisor.describeFailure(statusWriteError),
        };

        if (this.consecutiveStatusWriteFailures > 1)
        {
            this.channel().debug(
                `The queue supervisor still cannot write its status file (${this.consecutiveStatusWriteFailures} ` +
                "failed writes in a row).",
                context
            );

            return;
        }

        this.channel().warn(
            "The queue supervisor could not write its status file, so the file no longer shows the workers' " +
            "current state. The supervisor and its workers keep running. Until a write succeeds, queue:status " +
            "shows the last state written, queue:start cannot see its workers become ready, and once the " +
            "heartbeat is stale, queue:stop cannot vouch for the supervisor's pid, so it will not force-kill it. " +
            "Check that the storage/framework directory is writable and that the disk has space. Further failures " +
            "are logged at debug until a write succeeds.",
            context
        );
    }

    private stopHeartbeat(): void
    {
        if (this.heartbeatTimer !== null)
        {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }

    /** Only files this supervisor wrote: a lock taken over by another is left to it. */
    private removeInstanceFiles(): void
    {
        if (this.pidFile.read() !== process.pid)
        {
            return;
        }

        this.statusFile.remove();
        this.pidFile.remove();
    }
}
