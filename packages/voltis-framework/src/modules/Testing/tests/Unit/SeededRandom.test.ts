import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { SeededRandom } from "#voltis/modules/Testing/Internal/ModelCheck/SeededRandom";

/**
 * The random source the model checks draw from: one seed gives one
 * sequence, on every platform, so a failing seed replays exactly.
 */

/** The first `count` draws of `nextInteger(bound)` from a fresh source on `seed`. */
function drawsFrom(seed: number, count: number, bound: number = 1_000): number[]
{
    const random = new SeededRandom(seed);

    return Array.from({ length: count }, () => random.nextInteger(bound));
}

describe("SeededRandom", () => {
    test("one seed gives one sequence: two sources on it draw alike, and this one draws as it always has", () => {
        expect(drawsFrom(1, 6)).toEqual(drawsFrom(1, 6));

        // Pinned, so a change to the generator — which would silently
        // change every model check's sequences — fails here instead.
        expect(drawsFrom(1, 6)).toEqual([627, 2, 527, 981, 968, 281]);
    });

    test("different seeds give different sequences", () => {
        expect(drawsFrom(1, 6)).not.toEqual(drawsFrom(2, 6));
    });

    test("a seed is taken modulo 2^32 as an unsigned integer, so -1 is 2^32 - 1, 2^32 is 0, and the largest safe integers wrap too", () => {
        expect(drawsFrom(-1, 4)).toEqual(drawsFrom(2 ** 32 - 1, 4));
        expect(drawsFrom(2 ** 32, 4)).toEqual(drawsFrom(0, 4));
        // Wrapped before the first step: added to the generator's
        // increment unwrapped, a seed this large would round.
        expect(drawsFrom(Number.MAX_SAFE_INTEGER - 1, 4)).toEqual(drawsFrom(2 ** 32 - 2, 4));
    });

    test.each([
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["an infinity", Number.POSITIVE_INFINITY],
        ["a number past the safe integers", 2 ** 53],
    ])("a seed that is %s is refused, since it names no sequence", (_, seed) => {
        const refusal = FailureCapture.thrown(() => new SeededRandom(seed), Error);

        expect(refusal.message).toBe(`SeededRandom needs a whole seed, but was given ${seed}`);
    });

    test("nextInteger() stays below its bound and reaches every value under it", () => {
        const draws = drawsFrom(7, 600, 3);

        expect(draws.every((draw) => Number.isInteger(draw) && draw >= 0 && draw < 3)).toBe(true);
        expect(new Set(draws)).toEqual(new Set([0, 1, 2]));
    });

    test("a bound of one always draws zero", () => {
        expect(drawsFrom(5, 20, 1)).toEqual(Array.from({ length: 20 }, () => 0));
    });

    test.each([
        ["zero", 0],
        ["a negative number", -3],
        ["a fraction", 2.5],
        ["NaN", Number.NaN],
        ["a number past the safe integers", 2 ** 53],
    ])("nextInteger() refuses %s as a bound", (_, bound) => {
        const refusal = FailureCapture.thrown(() => new SeededRandom(1).nextInteger(bound), Error);

        expect(refusal.message).toContain("needs a positive whole bound");
    });

    test("pick() hands back one of its choices, each reachable", () => {
        const random = new SeededRandom(11);
        const picks = Array.from({ length: 300 }, () => random.pick(["a", "b", "c"] as const));

        expect(new Set(picks)).toEqual(new Set(["a", "b", "c"]));
    });

    test("pick() refuses an empty list of choices", () => {
        expect(FailureCapture.thrown(() => new SeededRandom(1).pick([]), Error).message).toBe("pick() needs at least one choice");
    });
});
