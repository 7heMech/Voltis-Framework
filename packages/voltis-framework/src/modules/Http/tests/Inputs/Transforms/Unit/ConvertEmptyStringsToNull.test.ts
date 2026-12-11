import { describe, expect, test } from "bun:test";

import { ConvertEmptyStringsToNull } from "#voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";

// `ConvertEmptyStringsToNull.apply(input)` is the built-in input transform that maps every
// EXACTLY-empty string leaf (`""`) to `null` across parsed request input. It is a one-line
// `leaf === "" ? null : leaf` over `StringLeafWalker`, so deep traversal is the walker's
// concern — these tests pin the conversion semantics: the strict `""` equality (the
// boundary that separates it from `TrimStrings`), that whitespace is NOT empty and is left
// intact, and that non-strings are never converted.

function applyConversion(input: unknown): unknown
{
    return new ConvertEmptyStringsToNull().apply(input);
}

describe("ConvertEmptyStringsToNull.apply", () => {
    describe("the empty-string conversion", () => {
        test("the exact empty string is converted to null", () => {
            expect(applyConversion("")).toBeNull();
        });

        test("a non-empty string is returned unchanged", () => {
            expect(applyConversion("hello")).toBe("hello");
        });

        test("a single-character string is returned unchanged", () => {
            expect(applyConversion("a")).toBe("a");
        });
    });

    describe("whitespace is NOT empty — the boundary against TrimStrings", () => {
        // This transform alone does not trim; it converts only `""`. A whitespace-only
        // field becomes `null` only when `TrimStrings` runs first and collapses it to `""`.
        test("a single space is left intact and is NOT converted to null", () => {
            expect(applyConversion(" ")).toBe(" ");
        });

        test("a tab character is left intact and is NOT converted to null", () => {
            // `\t` is U+0009; written as an escape, pinned by length.
            const result = applyConversion("\t");

            expect(result).toBe("\t");
            expect((result as string).length).toBe(1);
        });

        test("a run of mixed whitespace is left intact and is NOT converted to null", () => {
            const result = applyConversion("\t\n  ");

            expect(result).toBe("\t\n  ");
            expect((result as string).length).toBe(4);
        });

        test("a zero-width space (U+200B) is a non-empty string and is left intact", () => {
            // U+200B has no width but length 1 — it is not the empty string.
            const result = applyConversion("\u200B");

            expect(result).toBe("\u200B");
            expect((result as string).length).toBe(1);
        });
    });

    describe("non-string values are never converted", () => {
        test.each([
            ["number", 5],
            ["zero", 0],
            ["boolean false", false],
            ["boolean true", true],
            ["null", null],
            ["undefined", undefined],
            ["bigint", 9n],
        ])("a %s leaf passes through unchanged (the falsy ones are not coerced to null)", (_label, value) => {
            // Guards the strict `=== ""` check: `0`, `false`, `null`, `undefined` are falsy
            // but must NOT become `null` via this transform.
            expect(applyConversion(value)).toBe(value);
        });
    });

    describe("nested structures", () => {
        test("empty-string fields in a nested object become null; non-empty and non-string fields are preserved", () => {
            const input = {
                name:     "",
                nickname: "ada",
                age:      36,
                profile:  { bio: "", title: "engineer" },
            };

            const result = applyConversion(input);

            expect(result).toEqual({
                name:     null,
                nickname: "ada",
                age:      36,
                profile:  { bio: null, title: "engineer" },
            });
        });

        test("an array of strings has each exact empty string replaced by null in place", () => {
            const result = applyConversion(["", "a", ""]);

            expect(result).toEqual([null, "a", null]);
        });

        test("a whitespace element in an array survives while a truly-empty sibling becomes null", () => {
            const result = applyConversion(["", " ", "x"]);

            expect(result).toEqual([null, " ", "x"]);
        });

        test("empty strings buried in mixed object/array nesting are all converted", () => {
            const input = {
                tags:  ["", "keep"],
                items: [{ title: "" }, { title: "second" }],
            };

            const result = applyConversion(input);

            expect(result).toEqual({
                tags:  [null, "keep"],
                items: [{ title: null }, { title: "second" }],
            });
        });
    });

    describe("return contract", () => {
        test("the same container reference is returned (the walker mutates in place)", () => {
            const input = { value: "" };

            const result = applyConversion(input);

            expect(result).toBe(input);
            expect((input as { value: unknown }).value).toBeNull();
        });
    });
});
