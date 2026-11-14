import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDetachedProcessSpawner } from "@voltis/modules/Testing/Internal/Process/FakeDetachedProcessSpawner";

/**
 * The spawner the server's and the queue's launchers run against in their
 * unit suites: it starts no process, and the suites settle each child's
 * exit by hand. A fake that settled an exit on its own, or mixed up two
 * children, would let a launcher's wait for the wrong child pass.
 */
const SPAWN_OPTIONS = { argumentVector: ["bun", "main.ts", "queue:start"], workingDirectory: "/app", stdioFileDescriptor: 9 };

describe("FakeDetachedProcessSpawner", () =>
{
    test("each spawn is recorded and gets the next pid, and latest is the newest child", () =>
    {
        const spawner = new FakeDetachedProcessSpawner(100);

        const first = spawner.spawn(SPAWN_OPTIONS);
        const second = spawner.spawn({ ...SPAWN_OPTIONS, workingDirectory: "/other" });

        expect([first.pid, second.pid]).toEqual([100, 101]);
        expect(spawner.spawned.map((child) => child.spawnOptions.workingDirectory)).toEqual(["/app", "/other"]);
        expect(spawner.latest.pid).toBe(101);
        expect(spawner.spawnAttemptCount).toBe(2);
    });

    test("a child's exit settles only when the test settles it, with the code given", async () =>
    {
        const spawner = new FakeDetachedProcessSpawner();
        const child = spawner.spawn(SPAWN_OPTIONS);
        let exitCode = null as number | null;

        void child.exited.then((code) =>
        {
            exitCode = code;
        });
        await Bun.sleep(1);

        expect(exitCode).toBeNull();

        spawner.latest.exitWith(3);
        await child.exited;

        expect(exitCode).toBe(3);
    });

    test("failExit() rejects the exit, and kill and unref calls are recorded and heard", async () =>
    {
        const spawner = new FakeDetachedProcessSpawner();
        const child = spawner.spawn(SPAWN_OPTIONS);
        const heard: string[] = [];

        spawner.latest.onKillSignal = (signalName) => heard.push(signalName);
        child.kill("SIGTERM");
        child.kill("SIGKILL");
        child.unref();
        spawner.latest.failExit(new Error("the exit code could not be read"));

        expect(spawner.latest.killSignalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
        expect(heard).toEqual(["SIGTERM", "SIGKILL"]);
        expect(spawner.latest.unrefCallCount).toBe(1);
        expect((await FailureCapture.rejection(async () => await child.exited, Error)).message).toBe("the exit code could not be read");
    });

    test("failNextSpawn() makes the next spawn throw, counted as an attempt, and the one after it succeeds", () =>
    {
        const refusal = new Error("ENOENT: no such file or directory");
        const spawner = new FakeDetachedProcessSpawner().failNextSpawn(refusal);

        expect(FailureCapture.thrown(() => spawner.spawn(SPAWN_OPTIONS), Error)).toBe(refusal);
        expect(spawner.spawned).toEqual([]);
        expect(spawner.spawnAttemptCount).toBe(1);
        expect(spawner.spawn(SPAWN_OPTIONS).pid).toBe(43_210);
    });

    test("latest before any spawn fails, naming that nothing was spawned", () =>
    {
        expect(FailureCapture.thrown(() => new FakeDetachedProcessSpawner().latest, Error).message)
            .toBe("FakeDetachedProcessSpawner has spawned no child yet.");
    });
});
