import { describe, expect, test } from "bun:test";

import { IvCounterSaturatedError } from "@voltis/modules/Encryption/Errors/IvCounterSaturatedError";
import { IvGenerator } from "@voltis/modules/Encryption/Internal/IvGenerator";

describe("IvGenerator", () =>
{
    describe("default 12-byte IV (the AEAD shape)", () =>
    {
        test("produces a 12-byte IV when called with no argument", () =>
        {
            const generator = new IvGenerator();
            const iv = generator.next();
            expect(iv.length).toBe(12);
        });

        test("successive calls produce distinct IVs (counter increments)", () =>
        {
            const generator = new IvGenerator();
            const first  = generator.next();
            const second = generator.next();
            const third  = generator.next();

            expect(first.equals(second)).toBe(false);
            expect(second.equals(third)).toBe(false);
            expect(first.equals(third)).toBe(false);
        });

        test("the first 4 bytes (random prefix) stay constant across calls within the same generator", () =>
        {
            // The TLS-1.3-style design: random prefix per process,
            // counter increments within process. Two IVs from the
            // same generator must share the prefix and differ in
            // the counter portion.
            const generator = new IvGenerator();
            const first  = generator.next();
            const second = generator.next();

            expect(first.subarray(0, 4).equals(second.subarray(0, 4))).toBe(true);
            // Counter portion (bytes 4..12) must differ.
            expect(first.subarray(4).equals(second.subarray(4))).toBe(false);
        });

        test("counter portion increments by exactly 1 per call (big-endian u64)", () =>
        {
            const generator = new IvGenerator();
            const first  = generator.next();
            const second = generator.next();

            const firstCounter = first.readBigUInt64BE(4);
            const secondCounter = second.readBigUInt64BE(4);

            expect(secondCounter - firstCounter).toBe(1n);
        });

        test("first call returns counter value 0 (counter starts at 0 by design)", () =>
        {
            const generator = new IvGenerator();
            const first = generator.next();
            expect(first.readBigUInt64BE(4)).toBe(0n);
        });

        test("two independent generators produce different prefixes (random prefix per construction)", () =>
        {
            // Each `new IvGenerator()` rolls a fresh 32-bit random
            // prefix. Two independent generators sharing the same
            // counter (both at 0) must still produce different IVs
            // because their prefixes differ. The 2^-32 collision
            // probability is acceptable for this assertion — if
            // the test ever flakes here, it's a one-in-four-billion
            // event, not an implementation bug.
            const generatorA = new IvGenerator();
            const generatorB = new IvGenerator();
            const ivA = generatorA.next();
            const ivB = generatorB.next();

            expect(ivA.subarray(0, 4).equals(ivB.subarray(0, 4))).toBe(false);
        });
    });

    describe("length validation", () =>
    {
        test("accepts a custom length within the prefix-plus-counter range (5 to 12 bytes)", () =>
        {
            const generator = new IvGenerator();
            for (let length = 5; length <= 12; length = length + 1)
            {
                const iv = generator.next(length);
                expect(iv.length).toBe(length);
            }
        });

        test("rejects length 4 (would leave no counter bytes) with RangeError", () =>
        {
            const generator = new IvGenerator();
            expect(() => generator.next(4)).toThrow(RangeError);
        });

        test("rejects length 13 (one byte above the 4+8 max) with RangeError", () =>
        {
            const generator = new IvGenerator();
            expect(() => generator.next(13)).toThrow(RangeError);
        });

        test("rejects non-integer length with RangeError", () =>
        {
            const generator = new IvGenerator();
            expect(() => generator.next(8.5)).toThrow(RangeError);
        });

        test("rejects NaN length with RangeError", () =>
        {
            const generator = new IvGenerator();
            expect(() => generator.next(Number.NaN)).toThrow(RangeError);
        });
    });

    describe("counter saturation guard", () =>
    {
        // The counter is a 64-bit unsigned BigInt — saturation
        // requires 2^64 calls (~580 years at 1 billion calls per
        // second), so it is unreachable in any realistic process
        // lifetime. The guard exists for total correctness so a
        // wraparound never silently produces a colliding IV. We
        // test it by forcing the counter to the maximum value via
        // a (intentionally TypeScript-bypassing) direct field
        // access — there is no public API to set the counter,
        // and adding one solely for this test would be an
        // anti-pattern.

        test("calling next() when the counter is at its maximum value throws IvCounterSaturatedError", () =>
        {
            const generator = new IvGenerator();
            // Set the private counter field to its maximum value
            // (2^64 - 1). The TypeScript private modifier is
            // compile-time only; runtime access is fine here, and
            // there is no production code path that could replicate
            // this state.
            const internal = generator as unknown as { counter: bigint };
            internal.counter = (1n << 64n) - 1n;

            expect(() => generator.next()).toThrow(IvCounterSaturatedError);
        });
    });
});
