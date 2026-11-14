import { describe, expect, test } from "bun:test";

import type { WorkerProcessExit, WorkerSpawnOptions } from "@voltis/modules/Queue/Supervisor/WorkerSpawner";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeWorkerSpawner } from "@voltis/modules/Testing/Internal/Queue/FakeWorkerSpawner";

/**
 * The spawner a queue supervisor runs against in its unit suite: it starts
 * no process, and the suite sends each worker's messages and exits by
 * hand. The supervisor relies on a worker's exit being heard before its
 * `exited` settles, as the real spawner guarantees, so a fake that
 * settled them the other way round would hide that ordering.
 */
type HeardEvents = { readonly messages: unknown[]; readonly exits: WorkerProcessExit[] };

function spawnOptions(heard: HeardEvents): WorkerSpawnOptions
{
    return {
        argumentVector: ["bun", "main.ts", "queue:work", "--detached"],
        workingDirectory: "/app",
        onMessage: (message) =>
        {
            heard.messages.push(message);
        },
        onExit: (exit) =>
        {
            heard.exits.push(exit);
        },
    };
}

function emptyHeard(): HeardEvents
{
    return { messages: [], exits: [] };
}

describe("FakeWorkerSpawner", () =>
{
    test("each spawn is recorded with its options and the next pid, and running lists the workers not yet exited", () =>
    {
        const spawner = new FakeWorkerSpawner(500);
        const heard = emptyHeard();

        spawner.spawn(spawnOptions(heard));
        spawner.spawn(spawnOptions(heard));
        spawner.spawned[0]?.exitWith({ code: 0, signal: null });

        expect(spawner.spawned.map((worker) => worker.pid)).toEqual([500, 501]);
        expect(spawner.running.map((worker) => worker.pid)).toEqual([501]);
        expect(spawner.latest.spawnOptions.argumentVector).toEqual(["bun", "main.ts", "queue:work", "--detached"]);
    });

    test("reportReady() and send() reach the supervisor's message callback as sent", () =>
    {
        const spawner = new FakeWorkerSpawner();
        const heard = emptyHeard();

        spawner.spawn(spawnOptions(heard));
        spawner.latest.reportReady(65_000);
        spawner.latest.send("not a message");

        expect(heard.messages).toEqual([{ type: "ready", stopBudgetMs: 65_000 }, "not a message"]);
    });

    test("an exit is heard by the exit callback before exited settles, and only once", async () =>
    {
        const spawner = new FakeWorkerSpawner();
        const heard = emptyHeard();
        const handle = spawner.spawn(spawnOptions(heard));
        const exitsHeardWhenSettled: number[] = [];

        void handle.exited.then(() => exitsHeardWhenSettled.push(heard.exits.length));
        spawner.latest.exitWith({ code: 1, signal: null });
        spawner.latest.exitWith({ code: 0, signal: null });
        await handle.exited;

        expect(heard.exits).toEqual([{ code: 1, signal: null }]);
        expect(exitsHeardWhenSettled).toEqual([1]);
        expect(spawner.latest.exit).toEqual({ code: 1, signal: null });
    });

    test("each signal reaction exits on the signal it names, and records every signal sent", () =>
    {
        const spawner = new FakeWorkerSpawner();
        const heard = emptyHeard();

        for (const reaction of ["exits-on-sigterm", "exits-on-sigkill", "survives-everything", "manual"] as const)
        {
            spawner.signalReaction = reaction;
            spawner.spawn(spawnOptions(heard)).signal("SIGTERM");
        }

        expect(spawner.spawned.map((worker) => worker.exit)).toEqual([{ code: 0, signal: null }, null, null, null]);

        for (const worker of spawner.spawned)
        {
            worker.handle.signal("SIGKILL");
        }

        expect(spawner.spawned.map((worker) => worker.exit)).toEqual([
            { code: 0, signal: null },
            { code: null, signal: "SIGKILL" },
            null,
            null,
        ]);
        expect(spawner.spawned.map((worker) => worker.signalsReceived)).toEqual([
            ["SIGTERM", "SIGKILL"],
            ["SIGTERM", "SIGKILL"],
            ["SIGTERM", "SIGKILL"],
            ["SIGTERM", "SIGKILL"],
        ]);
    });

    test("failNextSpawn() makes the next spawn throw, counted as an attempt, and starts no worker", () =>
    {
        const refusal = new Error("ENOENT: no such file or directory");
        const spawner = new FakeWorkerSpawner().failNextSpawn(refusal);

        expect(FailureCapture.thrown(() => spawner.spawn(spawnOptions(emptyHeard())), Error)).toBe(refusal);
        expect([spawner.spawnAttemptCount, spawner.spawned.length]).toEqual([1, 0]);
        expect(FailureCapture.thrown(() => spawner.latest, Error).message).toBe("FakeWorkerSpawner has spawned no worker yet.");
    });
});
