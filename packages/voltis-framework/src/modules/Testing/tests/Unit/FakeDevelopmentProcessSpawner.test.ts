import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDevelopmentProcessSpawner } from "#voltis/modules/Testing/Internal/Process/FakeDevelopmentProcessSpawner";

/**
 * `voltis dev`'s supervisor is tested against this spawner: it starts no
 * process, and the suites end each one by hand. A fake that ended a
 * process on its own, or lost a signal it was sent, would let a case
 * about "exactly one SIGTERM" pass when two were sent.
 */
const ENVIRONMENT: Readonly<Record<string, string>> = { PATH: "/usr/bin" };

describe("FakeDevelopmentProcessSpawner", () =>
{
    test("each spawn is recorded with its command line, folder and environment, and gets the next pid", () =>
    {
        const spawner = new FakeDevelopmentProcessSpawner(500);

        const server = spawner.spawn(["bun", "main.ts", "serve"], "/app", { PATH: "/usr/bin", APP_NAME: "first" });
        const vite = spawner.spawn(["bun", "vite"], "/app", ENVIRONMENT);

        expect([server.pid, vite.pid]).toEqual([500, 501]);
        expect(spawner.latest.argumentVector).toEqual(["bun", "vite"]);
        expect(spawner.spawnedWith("serve").map((spawned) => spawned.pid)).toEqual([500]);
        expect(spawner.spawned[0]?.workingDirectory).toBe("/app");
        expect(spawner.spawned[0]?.environment).toEqual({ PATH: "/usr/bin", APP_NAME: "first" });
    });

    test("the environment recorded is a copy, so a later change to the one handed in does not rewrite it", () =>
    {
        const spawner = new FakeDevelopmentProcessSpawner();
        const handedIn: Record<string, string> = { APP_NAME: "first" };

        spawner.spawn(["serve"], "/app", handedIn);
        handedIn["APP_NAME"] = "second";

        expect(spawner.latest.environment).toEqual({ APP_NAME: "first" });
    });

    test("a process's exit settles only when the test ends it, with a code or with the signal that ended it", async () =>
    {
        const spawner = new FakeDevelopmentProcessSpawner();
        const first = spawner.spawn(["a"], "/app", ENVIRONMENT);
        const second = spawner.spawn(["b"], "/app", ENVIRONMENT);
        let settled = false;

        void first.exited.then(() =>
        {
            settled = true;
        });
        await Bun.sleep(1);

        expect(settled).toBe(false);
        expect(spawner.spawned[0]?.exited).toBe(false);

        spawner.spawned[0]?.exitWith(3);
        spawner.spawned[1]?.exitBySignal("SIGKILL");

        expect(await first.exited).toEqual({ code: 3, signal: null });
        expect(await second.exited).toEqual({ code: null, signal: "SIGKILL" });
        expect(spawner.spawned[0]?.exited).toBe(true);
    });

    test("failExitWith() makes the exit fail with the fault given, which a real process's never does, and marks it ended", async () =>
    {
        const spawner = new FakeDevelopmentProcessSpawner();
        const handle = spawner.spawn(["serve"], "/app", ENVIRONMENT);
        const fault = new Error("the exit could not be read");

        spawner.latest.failExitWith(fault);

        expect(await handle.exited.then(() => "settled", (rejection: unknown) => rejection)).toBe(fault);
        expect(spawner.latest.exited).toBe(true);
    });

    test("every signal sent is recorded in order, and onSignal lets a test end the process on one", async () =>
    {
        const spawner = new FakeDevelopmentProcessSpawner();
        const handle = spawner.spawn(["serve"], "/app", ENVIRONMENT);
        const spawned = spawner.latest;

        spawned.onSignal = (signalName) =>
        {
            if (signalName === "SIGKILL")
            {
                spawned.exitBySignal("SIGKILL");
            }
        };
        handle.signal("SIGTERM");
        handle.signal("SIGKILL");

        expect(spawned.signalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
        expect(await handle.exited).toEqual({ code: null, signal: "SIGKILL" });
    });

    test("onSpawn sees each process as it is spawned, and failNextSpawn() refuses one spawn only", () =>
    {
        const spawner = new FakeDevelopmentProcessSpawner();
        const seen: number[] = [];

        spawner.onSpawn = (spawned) =>
        {
            seen.push(spawned.pid);
        };
        spawner.failNextSpawn(new Error("ENOENT: bun"));

        const failure = FailureCapture.thrown(() => spawner.spawn(["vite"], "/app", ENVIRONMENT));

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe("ENOENT: bun");

        const spawned = spawner.spawn(["vite"], "/app", ENVIRONMENT);

        expect(seen).toEqual([spawned.pid]);
        expect(spawner.spawned).toHaveLength(1);
    });

    test("latest fails loud before any spawn", () =>
    {
        expect(() => new FakeDevelopmentProcessSpawner().latest).toThrow("has spawned no process yet");
    });
});
