import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { SeededModelCheck } from "@voltis/modules/Testing/Internal/ModelCheck/SeededModelCheck";
import { SeededRandom } from "@voltis/modules/Testing/Internal/ModelCheck/SeededRandom";

/**
 * The runner the model checks share: one run per seed, each with its
 * own random source, and a failure that names its seed and every step
 * taken, so it replays exactly.
 */

describe("SeededModelCheck", () => {
    test("runs the check once per seed, in order, each with a source on that seed", async () => {
        const firstDraws: [number, number][] = [];

        await SeededModelCheck.run([3, 1, 2], ({ random }) =>
        {
            firstDraws.push([firstDraws.length, random.nextInteger(1_000)]);
        });

        expect(firstDraws).toEqual([
            [0, new SeededRandom(3).nextInteger(1_000)],
            [1, new SeededRandom(1).nextInteger(1_000)],
            [2, new SeededRandom(2).nextInteger(1_000)],
        ]);
    });

    test("a failing run fails the check, naming its seed, every step it took in order, and the failure, which it keeps as the cause", async () => {
        const failure = new Error("the staged set and the model disagree");
        const seedsRun: number[] = [];

        const refusal = await FailureCapture.rejection(() => SeededModelCheck.run([5, 9, 13], ({ recordStep }) =>
        {
            seedsRun.push(seedsRun.length);
            recordStep("stage(a)");
            recordStep("remove(b)");

            if (seedsRun.length === 2)
            {
                throw failure;
            }
        }), Error);

        expect(refusal.message).toBe(
            "the model check failed for seed 9 after 2 steps:\n  1. stage(a)\n  2. remove(b)\nfailure: the staged set and the model disagree"
        );
        expect(refusal.cause).toBe(failure);
        expect(seedsRun).toEqual([0, 1]);
    });

    test("a check that rejects is reported the same way, and one step is written in the singular", async () => {
        const refusal = await FailureCapture.rejection(() => SeededModelCheck.run([4], async ({ recordStep }) =>
        {
            recordStep("commit()");
            await Promise.resolve();

            throw new Error("rolled back too far");
        }), Error);

        expect(refusal.message).toBe("the model check failed for seed 4 after 1 step:\n  1. commit()\nfailure: rolled back too far");
    });

    test("a thrown value that is no Error is described as text", async () => {
        const refusal = await FailureCapture.rejection(() => SeededModelCheck.run([1], () =>
        {
            throw "a bare string";
        }), Error);

        expect(refusal.message).toEndWith("failure: a bare string");
    });

    test("a seed the random source refuses fails the check as that refusal, once the seeds before it have run", async () => {
        const seedsRun: number[] = [];

        const refusal = await FailureCapture.rejection(() => SeededModelCheck.run([2, 1.5, 3], () =>
        {
            seedsRun.push(seedsRun.length);
        }), Error);

        expect(refusal.message).toBe("SeededRandom needs a whole seed, but was given 1.5");
        expect(seedsRun).toEqual([0]);
    });

    test("a check with no seeds is refused, since it would check nothing", async () => {
        const refusal = await FailureCapture.rejection(() => SeededModelCheck.run([], () => undefined), Error);

        expect(refusal.message).toBe("a seeded model check needs at least one seed");
    });
});
