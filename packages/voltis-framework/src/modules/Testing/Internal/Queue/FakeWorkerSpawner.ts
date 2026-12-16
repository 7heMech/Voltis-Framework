import { WorkerMessageProtocol } from "#voltis/modules/Queue/Supervisor/WorkerMessageProtocol";
import { WorkerSpawner } from "#voltis/modules/Queue/Supervisor/WorkerSpawner";
import type {
    SpawnedWorkerProcess,
    WorkerProcessExit,
    WorkerSpawnOptions,
} from "#voltis/modules/Queue/Supervisor/WorkerSpawner";

type WorkerSignalName = "SIGTERM" | "SIGKILL";

/**
 * How a fake worker answers the signals its supervisor sends:
 *
 * - `exits-on-sigterm`: drains and exits with code 0 at its first SIGTERM,
 *   as a worker with nothing running does.
 * - `exits-on-sigkill`: ignores SIGTERM, as a worker whose job runs past
 *   the stop budget does, and is ended by SIGKILL.
 * - `survives-everything`: exits on no signal, as a process stuck in the
 *   kernel can.
 * - `manual`: does nothing on its own; the test exits it.
 */
export type FakeWorkerSignalReaction = "exits-on-sigterm" | "exits-on-sigkill" | "survives-everything" | "manual";

/**
 * One worker a {@link FakeWorkerSpawner} handed the supervisor: what it was
 * spawned with, the signals it was sent, and the messages and exit the test
 * makes it send, through the callbacks the supervisor gave the spawner.
 */
export class FakeWorkerProcess
{
    public static readonly displayName: string = "FakeWorkerProcess";

    public readonly signalsReceived: WorkerSignalName[] = [];

    private readonly exitHandled: PromiseWithResolvers<void> = Promise.withResolvers<void>();
    private exitRecord: WorkerProcessExit | null = null;

    public constructor(
        public readonly pid: number,
        public readonly spawnOptions: WorkerSpawnOptions,
        public signalReaction: FakeWorkerSignalReaction
    ) {}

    /** The handle the supervisor holds. */
    public get handle(): SpawnedWorkerProcess
    {
        return {
            pid: this.pid,
            exited: this.exitHandled.promise,
            signal: (signalName) => this.receiveSignal(signalName),
        };
    }

    /** How the worker ended, or `null` while it runs. */
    public get exit(): WorkerProcessExit | null
    {
        return this.exitRecord;
    }

    public get hasExited(): boolean
    {
        return this.exitRecord !== null;
    }

    /** Sends the supervisor a ready report with `stopBudgetMs`, as `queue:work` does once it is taking jobs. */
    public reportReady(stopBudgetMs: number): void
    {
        this.send(WorkerMessageProtocol.ready(stopBudgetMs));
    }

    /** Sends the supervisor `message` over the IPC channel, as it arrives: before any validation. */
    public send(message: unknown): void
    {
        this.spawnOptions.onMessage(message);
    }

    /**
     * Ends the worker as `exit` says: the supervisor's exit callback hears it
     * first, then the handle's `exited` settles, in the order the real
     * spawner keeps. A worker that has already exited does nothing.
     */
    public exitWith(exit: WorkerProcessExit): void
    {
        if (this.exitRecord !== null)
        {
            return;
        }

        this.exitRecord = exit;

        try
        {
            this.spawnOptions.onExit(exit);
        }
        finally
        {
            this.exitHandled.resolve();
        }
    }

    private receiveSignal(signalName: WorkerSignalName): void
    {
        this.signalsReceived.push(signalName);

        if (this.exitRecord !== null)
        {
            return;
        }

        if (signalName === "SIGTERM" && this.signalReaction === "exits-on-sigterm")
        {
            this.exitWith({ code: 0, signal: null });
        }
        else if (signalName === "SIGKILL" && (this.signalReaction === "exits-on-sigterm" || this.signalReaction === "exits-on-sigkill"))
        {
            this.exitWith({ code: null, signal: "SIGKILL" });
        }
    }
}

/**
 * A `WorkerSpawner` that starts no process: it records every spawn, hands
 * the supervisor a {@link FakeWorkerProcess} per spawn, with pids counted
 * up from the first one given, each answering signals as the reaction set
 * for it says, and can refuse the next spawn as `Bun.spawn` refuses an
 * executable it cannot run. `QueueSupervisor` takes it where it takes a
 * spawner, so a test drives its workers' messages and exits by hand.
 */
export class FakeWorkerSpawner extends WorkerSpawner
{
    public static override readonly displayName: string = "FakeWorkerSpawner";

    /** Every worker spawned, in order. */
    public readonly spawned: FakeWorkerProcess[] = [];

    /** How many spawns were attempted, refused ones included. */
    public spawnAttemptCount: number = 0;

    /** The reaction each new worker starts with. */
    public signalReaction: FakeWorkerSignalReaction = "exits-on-sigterm";

    private readonly spawnFailures: Error[] = [];
    private nextPid: number;

    public constructor(firstPid: number = 52_000)
    {
        super();
        this.nextPid = firstPid;
    }

    /** The latest worker spawned; fails when none has been. */
    public get latest(): FakeWorkerProcess
    {
        const latestWorker = this.spawned.at(-1);

        if (latestWorker === undefined)
        {
            throw new Error("FakeWorkerSpawner has spawned no worker yet.");
        }

        return latestWorker;
    }

    /** The workers still running, in the order they were spawned. */
    public get running(): readonly FakeWorkerProcess[]
    {
        return this.spawned.filter((worker) => worker.hasExited === false);
    }

    /** Makes the next spawn throw `failure`. */
    public failNextSpawn(failure: Error): this
    {
        this.spawnFailures.push(failure);

        return this;
    }

    public override spawn(options: WorkerSpawnOptions): SpawnedWorkerProcess
    {
        this.spawnAttemptCount += 1;

        const spawnFailure = this.spawnFailures.shift();

        if (spawnFailure !== undefined)
        {
            throw spawnFailure;
        }

        const worker = new FakeWorkerProcess(this.nextPid, options, this.signalReaction);

        this.nextPid += 1;
        this.spawned.push(worker);

        return worker.handle;
    }
}
