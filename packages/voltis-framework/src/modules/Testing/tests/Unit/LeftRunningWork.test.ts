import { describe, expect, test } from "bun:test";

import { LeftRunningWork } from "@voltis/modules/Testing/Internal/Async/LeftRunningWork";

/**
 * `LeftRunningWork` stands in for code that forgets an `await`. A case
 * relies on two things: the work does not start before the gate opens,
 * and whatever started it is not kept waiting for it.
 */

describe("LeftRunningWork", () =>
{
    test("the work does not start until the gate resolves, and settled then carries its result", async () =>
    {
        const gate = Promise.withResolvers<void>();
        const steps: string[] = [];
        const leftRunning = LeftRunningWork.startAfter(gate.promise, async () =>
        {
            steps.push("worked");

            return "result";
        });

        await Promise.resolve();
        steps.push("gate still closed");
        gate.resolve();

        expect(await leftRunning.settled).toBe("result");
        expect(steps).toEqual(["gate still closed", "worked"]);
    });

    test("an async callback that returns it resolves at once, since it is an object and not the work's own promise", async () =>
    {
        const gate = Promise.withResolvers<void>();
        const startWork = async (): Promise<LeftRunningWork<string>> => LeftRunningWork.startAfter(gate.promise, async () => "late");
        const leftRunning = await startWork();

        expect(Reflect.has(leftRunning, "then")).toBe(false);
        gate.resolve();
        expect(await leftRunning.settled).toBe("late");
    });

    test("work that throws rejects settled with what it threw, for the case to read", async () =>
    {
        const failure = new Error("the left-running work failed");
        const leftRunning = LeftRunningWork.startAfter(Promise.resolve(), async () =>
        {
            throw failure;
        });

        await expect(leftRunning.settled).rejects.toBe(failure);
    });
});
