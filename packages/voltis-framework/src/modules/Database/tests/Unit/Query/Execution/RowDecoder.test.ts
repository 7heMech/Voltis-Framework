import { describe, expect, test } from "bun:test";

import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { RowDecoder } from "#voltis/modules/Database/Query/Execution/RowDecoder";
import { UnrepresentableNumericValueError } from "#voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * The per-cell conversions a query DECLARED. The rule that decides
 * every case below: past the representable domain the decode fails
 * LOUD, because bending a value into a nearby representable one is
 * exactly the corruption the guarded decodes exist to prevent. A
 * `9007199254740993` that quietly became `...992` would be wrong in a
 * way nothing downstream could notice.
 */

const decoder = new RowDecoder();

function captureUnrepresentable(work: () => unknown): UnrepresentableNumericValueError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(UnrepresentableNumericValueError);

        return thrown as UnrepresentableNumericValueError;
    }

    throw new Error("expected the decode to throw UnrepresentableNumericValueError, but it returned");
}

describe("RowDecoder", () => {
    describe("SQL NULL is a value under every decode", () => {
        test.each([DeclaredDecode.None, DeclaredDecode.Number, DeclaredDecode.BigInt, DeclaredDecode.Vector])(
            "the %s decode passes null through untouched",
            (decode) => {
                expect(decoder.decodeCell(null, decode)).toBeNull();
            }
        );
    });

    describe("the None decode", () => {
        test.each([
            ["a string", "9007199254740993"],
            ["a number", 5],
            ["a boolean", true],
            ["an array", [1, 2]],
        ])("passes %s through exactly as the driver gave it", (_label, value) => {
            expect(decoder.decodeCell(value as DatabaseValue, DeclaredDecode.None)).toEqual(value as DatabaseValue);
        });
    });

    describe("the Number decode", () => {
        test.each([
            ["a safe integer", 5, 5],
            ["zero", 0, 0],
            ["a negative digit string", "-7", -7],
            ["the safe-integer ceiling", Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
            ["a bigint inside the safe range", 5n, 5],
        ])("accepts %s", (_label, value, expected) => {
            expect(decoder.decodeSafeInteger(value as DatabaseValue)).toBe(expected);
        });

        test("negative zero decodes to zero, and IS zero", () => {
            expect(Object.is(decoder.decodeSafeInteger(-0), -0)).toBe(true);
        });

        test.each([
            ["a number past the safe range", 2 ** 53],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a bigint past the safe range", 9_007_199_254_740_993n],
            ["a digit string past the safe range", "9007199254740993"],
        ])("refuses %s rather than bending it to a nearby representable value", (_label, value) => {
            const error = captureUnrepresentable(() => decoder.decodeSafeInteger(value as DatabaseValue));

            expect(error.declaredDecode).toBe("number");
            expect(error.message).toContain("Read the cell undecoded to receive its exact text form");
        });

        test.each([
            ["exponential notation", "1e3"],
            ["surrounding whitespace", " 42 "],
            ["a numeric separator", "4_2"],
            ["hexadecimal", "0x10"],
            ["an empty string", ""],
            ["a fraction", "2.68"],
            ["Arabic-Indic digits", "٤٢"],
        ])("refuses %s — the integer pattern admits ASCII digits and a sign, nothing else", (_label, value) => {
            expect(captureUnrepresentable(() => decoder.decodeSafeInteger(value)).message).toContain(`received '${value}'`);
        });

        test.each([
            ["a boolean", true, "true"],
            ["an array", [1], "a array value"],
            ["an object", { a: 1 }, "a object value"],
        ])("refuses %s, describing what it was rather than echoing it", (_label, value, description) => {
            expect(captureUnrepresentable(() => decoder.decodeSafeInteger(value as DatabaseValue)).message)
                .toContain(`received '${description}'`);
        });

        test("decodeCount() is the same guard — a count is int8 text like any other", () => {
            expect(decoder.decodeCount("7")).toBe(7);
            expect(captureUnrepresentable(() => decoder.decodeCount("9007199254740993")).declaredDecode).toBe("number");
        });
    });

    describe("the BigInt decode", () => {
        test("a bigint passes through as itself", () => {
            expect(decoder.decodeBigInt(9_007_199_254_740_993n)).toBe(9_007_199_254_740_993n);
        });

        test("a safe integer converts exactly", () => {
            expect(decoder.decodeBigInt(5)).toBe(5n);
        });

        test("a digit string PAST the safe range is accepted — that is the whole point of asBigInt()", () => {
            expect(decoder.decodeBigInt("9007199254740993")).toBe(9_007_199_254_740_993n);
        });

        test("'-0' decodes to zero", () => {
            expect(decoder.decodeBigInt("-0")).toBe(0n);
        });

        test("a number past the safe range is refused — it already lost precision before the decode saw it", () => {
            expect(captureUnrepresentable(() => decoder.decodeBigInt(2 ** 53)).declaredDecode).toBe("bigint");
        });

        test.each([
            ["a fraction", "1.5"],
            ["exponential notation", "1e3"],
            ["an empty string", ""],
        ])("refuses %s", (_label, value) => {
            expect(captureUnrepresentable(() => decoder.decodeBigInt(value)).declaredDecode).toBe("bigint");
        });
    });

    describe("the Vector decode", () => {
        test("an already-decoded array of finite numbers passes through", () => {
            expect(decoder.decodeVector([1, 2, 3])).toEqual([1, 2, 3]);
        });

        test.each([
            ["a mixed array", [1, "2"]],
            ["an array holding NaN", [1, Number.NaN]],
            ["an array holding Infinity", [1, Number.POSITIVE_INFINITY]],
        ])("refuses %s — pgvector holds finite components only", (_label, value) => {
            expect(captureUnrepresentable(() => decoder.decodeVector(value as DatabaseValue)).declaredDecode).toBe("vector");
        });

        test("pgvector's text form parses, surrounding whitespace and all", () => {
            expect(decoder.decodeVector(" [1,2,3] ")).toEqual([1, 2, 3]);
        });

        test("the empty vector parses to an empty array rather than failing", () => {
            expect(decoder.decodeVector("[]")).toEqual([]);
        });

        test("fractional and negative components parse", () => {
            expect(decoder.decodeVector("[-1.5,0,2.25]")).toEqual([-1.5, 0, 2.25]);
        });

        test.each([
            ["text with no brackets", "1,2,3"],
            ["an empty component", "[1,,3]"],
            ["a non-numeric component", "[1,abc]"],
            ["a trailing comma", "[1,2,]"],
        ])("refuses %s, echoing the text so the malformed value is visible", (_label, value) => {
            expect(captureUnrepresentable(() => decoder.decodeVector(value)).message).toContain(`received '${value}'`);
        });

        test("a non-string, non-array value is refused by kind", () => {
            expect(captureUnrepresentable(() => decoder.decodeVector(5)).declaredDecode).toBe("vector");
        });

        describe("against a declared dimension count", () => {
            test("a cell of the declared width decodes, in text and array form alike", () => {
                expect(decoder.decodeVector("[1,2,3]", 3)).toEqual([1, 2, 3]);
                expect(decoder.decodeVector([1, 2, 3], 3)).toEqual([1, 2, 3]);
                expect(decoder.decodeCell("[1,2,3]", DeclaredDecode.Vector, 3)).toEqual([1, 2, 3]);
            });

            test.each([
                ["a narrower text cell", "[1,2]"],
                ["a wider text cell", "[1,2,3,4]"],
                ["the empty vector", "[]"],
                ["a narrower array", [1, 2]],
            ])("Regression: %s is refused under vector(3), naming the declared width — the count used to go unchecked on read", (_label, value) => {
                const error = captureUnrepresentable(() => decoder.decodeVector(value as DatabaseValue, 3));

                expect(error.declaredDecode).toBe("vector(3)");
                expect(error.message).toContain("declared 'vector(3)' decode");
            });

            test("with no declared count (a derived vector) any width passes, as before", () => {
                expect(decoder.decodeVector("[1,2,3,4]", null)).toEqual([1, 2, 3, 4]);
                expect(decoder.decodeVector("[1,2,3,4]")).toEqual([1, 2, 3, 4]);
            });
        });
    });

    describe("the echo is capped", () => {
        test("a long value is truncated with an ellipsis rather than pasted whole into the message", () => {
            const error = captureUnrepresentable(() => decoder.decodeSafeInteger("9".repeat(200)));

            expect(error.message).toContain("…");
            expect(error.message).toContain(`received '${"9".repeat(64)}…'`);
        });

        test("a value at the cap is echoed whole", () => {
            expect(captureUnrepresentable(() => decoder.decodeSafeInteger("9".repeat(64))).message)
                .toContain(`received '${"9".repeat(64)}'`);
        });
    });

    describe("an unknown decode", () => {
        test("fails loud rather than passing the cell through as if none was declared", () => {
            expect(captureUnrepresentable(() => decoder.decodeCell(1, "nonsense" as never)).message)
                .toContain("an unknown decode");
        });
    });
});
