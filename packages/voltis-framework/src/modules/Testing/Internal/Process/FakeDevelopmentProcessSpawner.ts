import { DevelopmentProcessSpawner } from "#voltis/modules/Console/Development/DevelopmentProcessSpawner";
import type { DevelopmentProcessExit } from "#voltis/modules/Console/Development/Types/DevelopmentProcessExit";
import type { SpawnedDevelopmentProcess } from "#voltis/modules/Console/Development/Types/SpawnedDevelopmentProcess";

type DevelopmentSignalName = "SIGTERM" | "SIGKILL";

/**
 * One process a {@link FakeDevelopmentProcessSpawner} handed out: the
 * command line, folder and environment it was started with, every
 * signal it was sent, and its exit, which the test settles, or never
 * settles, when it chooses.
 */
export class FakeDevelopmentProcess
{
    public static readonly displayName: string = "FakeDevelopmentProcess";

    public readonly signalsReceived: DevelopmentSignalName[] = [];

    /** Called with each signal the process is sent, after it is recorded, so a test can end the process on one. */
    public onSignal: ((signalName: DevelopmentSignalName) => void) | null = null;

    private readonly exit: PromiseWithResolvers<DevelopmentProcessExit> = Promise.withResolvers<DevelopmentProcessExit>();
    private hasExited: boolean = false;

    public constructor(
        public readonly pid: number,
        public readonly argumentVector: readonly string[],
        public readonly workingDirectory: string,
        public readonly environment: Readonly<Record<string, string>>
    ) {}

    /** The handle the supervisor holds. */
    public get handle(): SpawnedDevelopmentProcess
    {
        return {
            pid: this.pid,
            exited: this.exit.promise,
            signal: (signalName: DevelopmentSignalName) =>
            {
                this.signalsReceived.push(signalName);
                this.onSignal?.(signalName);
            },
        };
    }

    /** Whether the test has ended the process yet. */
    public get exited(): boolean
    {
        return this.hasExited;
    }

    /** Ends the process with `exitCode`, as a process that exits by itself or after its shutdown does. */
    public exitWith(exitCode: number): void
    {
        this.settle({ code: exitCode, signal: null });
    }

    /** Ends the process as one killed by `signalName` is ended: with no code. */
    public exitBySignal(signalName: string): void
    {
        this.settle({ code: null, signal: signalName });
    }

    /**
     * Makes the process's exit fail with `fault` in place of settling it,
     * which no real process does: Bun's exit never rejects. It is for the
     * supervisor's guard against a fault in work nothing awaits, which
     * reports the fault and ends the run.
     */
    public failExitWith(fault: Error): void
    {
        this.hasExited = true;
        this.exit.reject(fault);
    }

    private settle(processExit: DevelopmentProcessExit): void
    {
        this.hasExited = true;
        this.exit.resolve(processExit);
    }
}

/**
 * A `DevelopmentProcessSpawner` that starts no process: it records each
 * spawn and hands back a {@link FakeDevelopmentProcess}, with pids
 * counted up from the first one given, and can refuse the next spawn as
 * a spawn the operating system refused does. `voltis dev`'s supervisor
 * takes it where it takes a spawner.
 */
export class FakeDevelopmentProcessSpawner extends DevelopmentProcessSpawner
{
    public static override readonly displayName: string = "FakeDevelopmentProcessSpawner";

    /** Every process spawned, in order. */
    public readonly spawned: FakeDevelopmentProcess[] = [];

    /** Called with each process as it is spawned, so a test can script how it behaves. */
    public onSpawn: ((spawnedProcess: FakeDevelopmentProcess) => void) | null = null;

    private readonly spawnFailures: Error[] = [];
    private nextPid: number;

    public constructor(firstPid: number = 52_100)
    {
        super();
        this.nextPid = firstPid;
    }

    /** The latest process spawned; fails when none has been. */
    public get latest(): FakeDevelopmentProcess
    {
        const latestProcess = this.spawned.at(-1);

        if (latestProcess === undefined)
        {
            throw new Error("FakeDevelopmentProcessSpawner has spawned no process yet.");
        }

        return latestProcess;
    }

    /** The processes whose command line holds `argument`, in the order they were spawned. */
    public spawnedWith(argument: string): readonly FakeDevelopmentProcess[]
    {
        return this.spawned.filter((spawnedProcess) => spawnedProcess.argumentVector.includes(argument));
    }

    /** Makes the next spawn throw `failure`, as `Bun.spawn` throws for an executable it cannot run. */
    public failNextSpawn(failure: Error): this
    {
        this.spawnFailures.push(failure);

        return this;
    }

    public override spawn(
        argumentVector: readonly string[],
        workingDirectory: string,
        environment: Readonly<Record<string, string>>
    ): SpawnedDevelopmentProcess
    {
        const spawnFailure = this.spawnFailures.shift();

        if (spawnFailure !== undefined)
        {
            throw spawnFailure;
        }

        const spawnedProcess = new FakeDevelopmentProcess(this.nextPid, [...argumentVector], workingDirectory, { ...environment });

        this.nextPid += 1;
        this.spawned.push(spawnedProcess);
        this.onSpawn?.(spawnedProcess);

        return spawnedProcess.handle;
    }
}
