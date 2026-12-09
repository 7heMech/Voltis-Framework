import { describe, expect, test } from "bun:test";

import { Base64Padding } from "@voltis/modules/Encryption/Internal/Base64Padding";

/**
 * The padding strip the Encryption decoders compare their input with.
 * The signed-token and envelope decoders run it on cookie values and
 * signed URLs before anything authenticates them, so this file pins
 * what it removes (only the `=` at the end) and that its time grows
 * only with the input's length, even when a long run of `=` is
 * followed by another character.
 */

const HOSTILE_INPUT_LENGTH = 50_000;

/**
 * Removing the padding from a hostile input of the length above takes
 * well under a millisecond. The quadratic regular expression the strip
 * replaces takes over a second on the same input, so the budget leaves
 * room for a loaded machine and still fails that pattern.
 */
const STRIP_TIME_BUDGET_MS = 100;

describe("Base64Padding", () =>
{
    describe("stripFrom", () =>
    {
        test.each([
            ["text with no padding", "aGVsbG8", "aGVsbG8"],
            ["one trailing `=`", "aGVsbG8=", "aGVsbG8"],
            ["two trailing `=`", "YQ==", "YQ"],
            ["more trailing `=` than base64 ever writes", "YQ=====", "YQ"],
            ["text that is only padding", "===", ""],
            ["empty text", "", ""],
        ])("removes the padding from %s", (_description, input, expected) =>
        {
            expect(Base64Padding.stripFrom(input)).toBe(expected);
        });

        test("keeps a `=` that is not at the end, so the decoders' comparison still fails on it", () =>
        {
            expect(Base64Padding.stripFrom("a=Q==")).toBe("a=Q");
            expect(Base64Padding.stripFrom("==a")).toBe("==a");
        });

        test("keeps characters that only look like padding, such as a full-width equals sign", () =>
        {
            // U+FF1D FULLWIDTH EQUALS SIGN is not base64 padding.
            expect(Base64Padding.stripFrom("YQ＝")).toBe("YQ＝");
        });
    });

    describe("time taken on hostile input", () =>
    {
        test.each([
            ["a long run of `=` followed by another character", "=".repeat(HOSTILE_INPUT_LENGTH) + "x"],
            ["alternating `=` and another character", "=x".repeat(HOSTILE_INPUT_LENGTH / 2)],
            ["a long run of `=` at the end", "x" + "=".repeat(HOSTILE_INPUT_LENGTH)],
        ])("strips %s within the budget", (_description, input) =>
        {
            const startedAt = performance.now();
            const stripped = Base64Padding.stripFrom(input);
            const elapsedMs = performance.now() - startedAt;

            expect(elapsedMs).toBeLessThan(STRIP_TIME_BUDGET_MS);
            expect(stripped.endsWith("=")).toBe(false);
        });
    });
});
