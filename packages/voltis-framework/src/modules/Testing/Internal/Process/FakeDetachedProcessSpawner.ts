import { DetachedProcessSpawner } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import type { DetachedSpawnOptions, SpawnedDetachedProcess } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";

type KillSignalName = "SIGTERM" | "SIGKILL";

/**
 * One child a {@link FakeDetachedProcessSpawner} handed out: what it was
 * spawned with, the signals and unref calls it received, and its exit,
 * which the test settles, or never settles, when it chooses.
 */
export class FakeDetachedProcess
{
    public static readonly displayName: string = "FakeDetachedProcess";

    public readonly killSignalsReceived: KillSignalName[] = [];
    public unrefCallCount: number = 0;

    /** Called with each signal the child is sent, after it is recorded, so a test can exit the child on one. */
    public onKillSignal: ((signalName: KillSignalName) => void) | null = null;

    private readonly exit: PromiseWithResolvers<number> = Promise.withResolvers<number>();

    public constructor(public readonly pid: number, public readonly spawnOptions: DetachedSpawnOptions) {}

    /** The handle the launcher holds. */
    public get handle(): SpawnedDetachedProcess
    {
        return {
            pid: this.pid,
            exited: this.exit.promise,
            unref: () =>
            {
                this.unrefCallCount += 1;
            },
            kill: (signalName: KillSignalName) =>
            {
                this.killSignalsReceived.push(signalName);
                this.onKillSignal?.(signalName);
            },
        };
    }

    /** Exits the child with `exitCode`. */
    public exitWith(exitCode: number): void
    {
        this.exit.resolve(exitCode);
    }

    /** Settles the child's exit with a rejection, as an exit whose code could not be read does. */
    public failExit(reason: Error): void
    {
        this.exit.reject(reason);
    }
}

/**
 * A `DetachedProcessSpawner` that starts no process: it records every
 * spawn, hands back a {@link FakeDetachedProcess} per spawn, with pids
 * counted up from the first one given, and can refuse the next spawn as a
 * spawn the OS refused does. The server's and the queue's launchers take
 * it where they take a spawner.
 */
export class FakeDetachedProcessSpawner extends DetachedProcessSpawner
{
    public static override readonly displayName: string = "FakeDetachedProcessSpawner";

    /** Every child spawned, in order. */
    public readonly spawned: FakeDetachedProcess[] = [];

    /** How many spawns were attempted, refused ones included. */
    public spawnAttemptCount: number = 0;

    private readonly spawnFailures: Error[] = [];
    private nextPid: number;

    public constructor(firstPid: number = 43_210)
    {
        super();
        this.nextPid = firstPid;
    }

    /** The latest child spawned; fails when none has been. */
    public get latest(): FakeDetachedProcess
    {
        const latestChild = this.spawned.at(-1);

        if (latestChild === undefined)
        {
            throw new Error("FakeDetachedProcessSpawner has spawned no child yet.");
        }

        return latestChild;
    }

    /** Makes the next spawn throw `failure`, as `Bun.spawn` throws for an executable it cannot run. */
    public failNextSpawn(failure: Error): this
    {
        this.spawnFailures.push(failure);

        return this;
    }

    public override spawn(options: DetachedSpawnOptions): SpawnedDetachedProcess
    {
        this.spawnAttemptCount += 1;

        const spawnFailure = this.spawnFailures.shift();

        if (spawnFailure !== undefined)
        {
            throw spawnFailure;
        }

        const child = new FakeDetachedProcess(this.nextPid, options);

        this.nextPid += 1;
        this.spawned.push(child);

        return child.handle;
    }
}
