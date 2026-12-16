import { describe, expect, test } from "bun:test";
import { ByteSize } from "#voltis/modules/Utilities/ByteSize/ByteSize";

describe("ByteSize", () => {
    describe("public export surface (voltis/utilities)", () => {
        test("the Utilities barrel re-exports the canonical ByteSize class", async () => {
            const utilitiesPublicApi = await import("#voltis/modules/Utilities/main");

            expect(utilitiesPublicApi.ByteSize).toBe(ByteSize);
            expect(utilitiesPublicApi.ByteSize.mebibytes(16)).toBe(16777216);
        });
    });

    describe("unit factories produce IEC binary byte counts", () => {
        test("bytes() returns the value unchanged for whole numbers", () => {
            expect(ByteSize.bytes(0)).toBe(0);
            expect(ByteSize.bytes(1)).toBe(1);
            expect(ByteSize.bytes(16777216)).toBe(16777216);
        });

        test("kibibytes() multiplies by 1024", () => {
            expect(ByteSize.kibibytes(1)).toBe(1024);
            expect(ByteSize.kibibytes(8)).toBe(8192);
            expect(ByteSize.kibibytes(512)).toBe(524288);
        });

        test("mebibytes() multiplies by 1024^2 — the config default 16 MiB is exactly 16777216", () => {
            expect(ByteSize.mebibytes(1)).toBe(1048576);
            expect(ByteSize.mebibytes(16)).toBe(16777216);
        });

        test("gibibytes() multiplies by 1024^3", () => {
            expect(ByteSize.gibibytes(1)).toBe(1073741824);
            expect(ByteSize.gibibytes(2)).toBe(2147483648);
        });

        test("fractional unit values resolve exactly when the result is whole", () => {
            // 1.5 KiB = 1536 bytes — no flooring needed, the maths is exact.
            expect(ByteSize.kibibytes(1.5)).toBe(1536);
            expect(ByteSize.mebibytes(0.5)).toBe(524288);
        });

        test("results are floored to a whole number of bytes when the maths is not exact", () => {
            // 1.5 bytes is not a transmissible quantity — floor, never round up.
            expect(ByteSize.bytes(1.5)).toBe(1);
            expect(ByteSize.bytes(0.9)).toBe(0);
        });
    });

    describe("invalid input rejection — pins the RangeError from the factory's own guard", () => {
        test("rejects NaN, naming the offending method so the message is actionable", () => {
            expect(() => ByteSize.bytes(Number.NaN)).toThrow(RangeError);
            expect(() => ByteSize.bytes(Number.NaN)).toThrow("ByteSize.bytes() requires a finite, non-negative number");
        });

        test("rejects positive and negative Infinity", () => {
            expect(() => ByteSize.mebibytes(Number.POSITIVE_INFINITY)).toThrow(RangeError);
            expect(() => ByteSize.mebibytes(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
        });

        test("rejects negative values on every factory", () => {
            expect(() => ByteSize.bytes(-1)).toThrow(RangeError);
            expect(() => ByteSize.kibibytes(-1)).toThrow(RangeError);
            expect(() => ByteSize.mebibytes(-0.1)).toThrow(RangeError);
            expect(() => ByteSize.gibibytes(-100)).toThrow(RangeError);
        });

        test("rejects negative zero — IEEE 754's -0 passes a plain < 0 check, so the sign bit is tested explicitly", () => {
            expect(() => ByteSize.bytes(-0)).toThrow(RangeError);
            expect(() => ByteSize.mebibytes(-0)).toThrow(RangeError);
            // String(-0) renders as "0", which would make the rejection
            // claim the caller passed a valid zero — the message must
            // carry the sign for the failure to be diagnosable.
            expect(() => ByteSize.bytes(-0)).toThrow("got -0");
        });

        test("rejects results beyond the safe integer range — and the rejection comes from the overflow guard, not the input guard", () => {
            // Number.MAX_SAFE_INTEGER gibibytes is a valid INPUT (finite,
            // non-negative) whose RESULT overflows — only the post-multiply
            // guard can catch it.
            expect(() => ByteSize.gibibytes(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
            expect(() => ByteSize.gibibytes(Number.MAX_SAFE_INTEGER)).toThrow("exceeds the safe integer range");
        });
    });

    describe("isPositiveByteCount() — the shared validity predicate behind config and route validation", () => {
        test("accepts positive whole byte counts", () => {
            expect(ByteSize.isPositiveByteCount(1)).toBe(true);
            expect(ByteSize.isPositiveByteCount(16777216)).toBe(true);
            expect(ByteSize.isPositiveByteCount(Number.MAX_SAFE_INTEGER)).toBe(true);
        });

        test("rejects zero — a zero-byte cap would reject every body and is never a deliberate config", () => {
            expect(ByteSize.isPositiveByteCount(0)).toBe(false);
        });

        test("rejects negative zero — IEEE 754's -0 is not greater than zero", () => {
            expect(ByteSize.isPositiveByteCount(-0)).toBe(false);
        });

        test("rejects negative and fractional numbers", () => {
            expect(ByteSize.isPositiveByteCount(-1)).toBe(false);
            expect(ByteSize.isPositiveByteCount(1.5)).toBe(false);
        });

        test("rejects NaN and the infinities", () => {
            expect(ByteSize.isPositiveByteCount(Number.NaN)).toBe(false);
            expect(ByteSize.isPositiveByteCount(Number.POSITIVE_INFINITY)).toBe(false);
            expect(ByteSize.isPositiveByteCount(Number.NEGATIVE_INFINITY)).toBe(false);
        });

        test("rejects values above the safe integer range", () => {
            expect(ByteSize.isPositiveByteCount(Number.MAX_SAFE_INTEGER + 2)).toBe(false);
        });

        test("rejects non-number types — numeric strings included, the env layer owns coercion", () => {
            expect(ByteSize.isPositiveByteCount("16777216")).toBe(false);
            expect(ByteSize.isPositiveByteCount(null)).toBe(false);
            expect(ByteSize.isPositiveByteCount(undefined)).toBe(false);
            expect(ByteSize.isPositiveByteCount({})).toBe(false);
            expect(ByteSize.isPositiveByteCount(true)).toBe(false);
            expect(ByteSize.isPositiveByteCount(16n)).toBe(false);
        });

        test("composes with the factories — every factory output above zero satisfies the predicate", () => {
            expect(ByteSize.isPositiveByteCount(ByteSize.kibibytes(8))).toBe(true);
            expect(ByteSize.isPositiveByteCount(ByteSize.mebibytes(16))).toBe(true);
            expect(ByteSize.isPositiveByteCount(ByteSize.gibibytes(1))).toBe(true);
        });
    });
});
