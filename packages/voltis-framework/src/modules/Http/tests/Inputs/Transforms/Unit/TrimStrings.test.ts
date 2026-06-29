import { describe, expect, test } from "bun:test";

import { TrimStrings } from "@voltis/modules/Http/Inputs/Transforms/TrimStrings";

// `TrimStrings.apply(input)` is the built-in input transform that trims leading and
// trailing whitespace from every string leaf in parsed request input. It is a one-line
// `leaf.trim()` over `StringLeafWalker`, so deep traversal and the non-plain-object skip
// are covered by the walker's own suite — these tests pin the trim semantics specifically:
// exactly what JavaScript's `String.prototype.trim` removes, the whitespace-only collapse
// to `""` (which `ConvertEmptyStringsToNull` later turns into `null`), and that the
// structure is returned for chaining.

function applyTrim(input: unknown): unknown
{
    return new TrimStrings().apply(input);
}

describe("TrimStrings.apply", () => {
    describe("trimming string leaves", () => {
        test("leading and trailing spaces are stripped, inner spacing is preserved", () => {
            expect(applyTrim("  hello world  ")).toBe("hello world");
        });

        test("control whitespace — tabs and newlines — is stripped on both sides", () => {
            // `\t` (U+0009) and `\n` (U+000A) are whitespace to `trim`; written as escapes
            // so the source stays plain text.
            expect(applyTrim("\t\n x \n")).toBe("x");
        });

        test("a carriage return and form feed surrounding the value are stripped", () => {
            // `\r` (U+000D) and `\f` (U+000C) are also `trim` whitespace.
            expect(applyTrim("\r\f value \f\r")).toBe("value");
        });

        test("an already-trimmed string is returned identical", () => {
            expect(applyTrim("clean")).toBe("clean");
        });

        test("a unicode no-break space (U+00A0) surrounding the value is stripped — trim covers it", () => {
            // Pins the documented behaviour of `String.prototype.trim`, which removes
            // U+00A0 along with ASCII whitespace.
            expect(applyTrim("\u00A0middle\u00A0")).toBe("middle");
        });

        test("interior whitespace, including tabs and newlines between words, is left untouched", () => {
            expect(applyTrim("  a\tb\nc  ")).toBe("a\tb\nc");
        });
    });

    describe("empty and whitespace-only strings", () => {
        test("an empty string stays an empty string", () => {
            expect(applyTrim("")).toBe("");
        });

        test("a spaces-only string collapses to an empty string", () => {
            // This collapse is what lets `ConvertEmptyStringsToNull`, declared after
            // `TrimStrings`, turn `"   "` into `null`.
            expect(applyTrim("   ")).toBe("");
        });

        test("a string of mixed control whitespace collapses to an empty string", () => {
            const result = applyTrim("\t\n\r\f ");

            expect(result).toBe("");
            expect((result as string).length).toBe(0);
        });
    });

    describe("non-string values are left untouched", () => {
        test.each([
            ["number", 5],
            ["zero", 0],
            ["boolean", true],
            ["null", null],
            ["undefined", undefined],
            ["bigint", 7n],
        ])("a %s leaf passes through unchanged", (_label, value) => {
            expect(applyTrim(value)).toBe(value);
        });
    });

    describe("nested structures", () => {
        test("string fields throughout a nested object are trimmed; non-strings are preserved", () => {
            const input = {
                name:    "  ada  ",
                age:     36,
                address: { city: "  london  ", postcode: " SW1 " },
            };

            const result = applyTrim(input);

            expect(result).toEqual({
                name:    "ada",
                age:     36,
                address: { city: "london", postcode: "SW1" },
            });
        });

        test("every string element of a nested array is trimmed, including a whitespace-only element collapsing to empty", () => {
            const input = ["  a  ", "   ", "b"];

            const result = applyTrim(input);

            expect(result).toEqual(["a", "", "b"]);
        });

        test("strings buried in mixed object/array nesting are all trimmed", () => {
            const input = {
                tags:  ["  one  ", "  two  "],
                items: [{ title: "  first  " }, { title: "  second  " }],
            };

            const result = applyTrim(input);

            expect(result).toEqual({
                tags:  ["one", "two"],
                items: [{ title: "first" }, { title: "second" }],
            });
        });
    });

    describe("return contract", () => {
        test("the same container reference is returned (the walker mutates in place)", () => {
            const input = { value: "  x  " };

            const result = applyTrim(input);

            expect(result).toBe(input);
        });

        test("an array root is returned by identity", () => {
            const input = ["  x  "];

            const result = applyTrim(input);

            expect(result).toBe(input);
        });
    });
});
