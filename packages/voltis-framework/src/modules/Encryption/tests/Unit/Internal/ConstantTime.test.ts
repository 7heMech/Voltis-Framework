import { describe, expect, test } from "bun:test";

import { ConstantTime } from "@voltis/modules/Encryption/Internal/ConstantTime";

describe("ConstantTime.equal", () =>
{
    // ConstantTime wraps `node:crypto.timingSafeEqual` and absorbs
    // length mismatches into a `false` return (the underlying
    // node primitive throws on length-mismatch, which is correct
    // for the byte-level comparison but inconvenient at the
    // framework's authentication boundaries). These tests pin the
    // wrapper's contract: equal length + equal bytes → true;
    // every other shape → false (never throws).

    test("returns true for two byte-identical Buffers", () =>
    {
        const left  = Buffer.from([0x01, 0x02, 0x03, 0x04]);
        const right = Buffer.from([0x01, 0x02, 0x03, 0x04]);
        expect(ConstantTime.equal(left, right)).toBe(true);
    });

    test("returns false for two same-length Buffers that differ in one byte", () =>
    {
        const left  = Buffer.from([0x01, 0x02, 0x03, 0x04]);
        const right = Buffer.from([0x01, 0x02, 0x03, 0x05]);
        expect(ConstantTime.equal(left, right)).toBe(false);
    });

    test("returns false for two same-length Buffers that differ in the first byte", () =>
    {
        // First-byte-mismatch could theoretically take a different
        // amount of time inside a non-constant-time implementation.
        // Pinning this case proves the comparison covers the full
        // buffer regardless of where the difference is.
        const left  = Buffer.from([0xff, 0x02, 0x03, 0x04]);
        const right = Buffer.from([0x00, 0x02, 0x03, 0x04]);
        expect(ConstantTime.equal(left, right)).toBe(false);
    });

    test("returns false (does NOT throw) when Buffers have different lengths", () =>
    {
        // The wrapper's whole point — the raw
        // crypto.timingSafeEqual throws on length mismatch, which
        // is wrong for an authentication boundary that should
        // collapse all "not equal" outcomes into a single false
        // return. Pin the no-throw behaviour.
        const short = Buffer.from([0x01, 0x02]);
        const long  = Buffer.from([0x01, 0x02, 0x03, 0x04]);

        expect(() => ConstantTime.equal(short, long)).not.toThrow();
        expect(ConstantTime.equal(short, long)).toBe(false);
    });

    test("returns false when one Buffer is empty and the other is not", () =>
    {
        const empty = Buffer.alloc(0);
        const nonEmpty = Buffer.from([0x01]);

        expect(ConstantTime.equal(empty, nonEmpty)).toBe(false);
        expect(ConstantTime.equal(nonEmpty, empty)).toBe(false);
    });

    test("returns true for two empty Buffers", () =>
    {
        const leftEmpty  = Buffer.alloc(0);
        const rightEmpty = Buffer.alloc(0);
        expect(ConstantTime.equal(leftEmpty, rightEmpty)).toBe(true);
    });

    test("comparison is symmetric — equal(a, b) === equal(b, a)", () =>
    {
        const aMatchB     = Buffer.from([0x01, 0x02]);
        const alsoMatchA  = Buffer.from([0x01, 0x02]);
        const differentLen = Buffer.from([0x01, 0x02, 0x03]);
        const sameLenDiff  = Buffer.from([0x01, 0x03]);

        expect(ConstantTime.equal(aMatchB, alsoMatchA)).toBe(ConstantTime.equal(alsoMatchA, aMatchB));
        expect(ConstantTime.equal(aMatchB, differentLen)).toBe(ConstantTime.equal(differentLen, aMatchB));
        expect(ConstantTime.equal(aMatchB, sameLenDiff)).toBe(ConstantTime.equal(sameLenDiff, aMatchB));
    });
});
