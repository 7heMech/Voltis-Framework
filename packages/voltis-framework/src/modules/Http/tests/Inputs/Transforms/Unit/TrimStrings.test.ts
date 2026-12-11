import { describe, expect, test } from "bun:test";

import { ConvertEmptyStringsToNull } from "#voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";
import { TrimStrings } from "#voltis/modules/Http/Inputs/Transforms/TrimStrings";

/**
 * `TrimStrings.apply(input)` is the built-in input transform that trims leading and
 * trailing whitespace from every string leaf in parsed request input, over
 * `StringLeafWalker`, so deep traversal and the non-plain-object skip are covered by the
 * walker's own suite. These tests pin the trim semantics specifically: exactly what
 * JavaScript's `String.prototype.trim` removes, the whitespace-only collapse to `""`
 * (which `ConvertEmptyStringsToNull` later turns into `null`), that the structure is
 * returned for chaining, and the fields it leaves as they were typed: a password is
 * hashed exactly as the visitor entered it, so a field whose name contains `password`,
 * at any depth and in any case, is never trimmed, nor is anything nested under one, and
 * an application changes that list through a subclass.
 */

function applyTrim(input: unknown): unknown
{
    return new TrimStrings().apply(input);
}

/** How an application leaves a field of its own untrimmed beside the password: it extends the transform and lists the subclass in its place. */
class TrimInputStrings extends TrimStrings
{
    protected override neverTrimmedNames(): readonly string[]
    {
        return ["password", "passphrase"];
    }
}

/** An application that replaces the list with one of its own, which no longer names the password. */
class LeavePinsUntrimmed extends TrimStrings
{
    protected override neverTrimmedNames(): readonly string[]
    {
        return ["PIN"];
    }
}

/** An application that trims every field, the password among them. */
class TrimEverything extends TrimStrings
{
    protected override neverTrimmedNames(): readonly string[]
    {
        return [];
    }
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

describe("TrimStrings.apply — the fields left as they were typed", () => {
    test("a password with a space at each end is left as typed, at any depth, while the fields beside it are still trimmed", () => {
        const result = applyTrim({
            name: "  Ada  ",
            password: " typed pass word ",
            user: { newPassword: " nested ", city: "  London  " },
            notes: ["  one  "],
        });

        expect(result).toEqual({
            name: "Ada",
            password: " typed pass word ",
            user: { newPassword: " nested ", city: "London" },
            notes: ["one"],
        });
    });

    test.each([
        ["password"],
        ["Password"],
        ["PASSWORD_CONFIRMATION"],
        ["current_password"],
        ["newPassword"],
    ])("a field named %s, whose name contains password in some case, is left untrimmed", (fieldName) => {
        expect(applyTrim({ [fieldName]: "  kept  " })).toEqual({ [fieldName]: "  kept  " });
    });

    test("a string in a list held by a password field has that field's name, so every element is left untrimmed", () => {
        expect(applyTrim({ passwords: ["  first  ", ["  nested  "]] })).toEqual({ passwords: ["  first  ", ["  nested  "]] });
    });

    test("every field nested under a password field is left as typed, however deep, as in password[current] and password[new]", () => {
        expect(applyTrim({
            password: { current: " old one ", new: " new one ", confirmation: { again: " new one " } },
            name: "  Ada  ",
        })).toEqual({
            password: { current: " old one ", new: " new one ", confirmation: { again: " new one " } },
            name: "Ada",
        });
    });

    test("a field is left as typed when any field it sits under names a password, while a sibling of that field is trimmed", () => {
        expect(applyTrim({ settings: { passwordPolicy: { note: " kept " }, theme: " dark " } }))
            .toEqual({ settings: { passwordPolicy: { note: " kept " }, theme: "dark" } });
    });

    test("a password field inside an object inside a list is left untrimmed, by its own name", () => {
        expect(applyTrim({ users: [{ password: "  kept  ", name: "  Ada  " }] })).toEqual({ users: [{ password: "  kept  ", name: "Ada" }] });
    });

    test("a string that is the input itself, or sits in a list no field holds, has no name and is trimmed", () => {
        expect(applyTrim("  password  ")).toBe("password");
        expect(applyTrim(["  password  "])).toEqual(["password"]);
    });

    test("whitespace other than spaces around a password is left too, a no-break space included", () => {
        expect(applyTrim({ password: "\t\u00A0secret\u00A0\n" })).toEqual({ password: "\t\u00A0secret\u00A0\n" });
    });

    test("a password of spaces alone stays text, so ConvertEmptyStringsToNull after it keeps it as text, while a name of spaces becomes null", () => {
        const trimmed = applyTrim({ password: "   ", name: "   " });
        const converted = new ConvertEmptyStringsToNull().apply(trimmed);

        expect(converted).toEqual({ password: "   ", name: null });
    });
});

describe("TrimStrings.apply — an application's own list", () => {
    test("a subclass's list replaces the default, so its own field is left as typed beside the password", () => {
        const result = new TrimInputStrings().apply({ password: " p ", passphrase: " kept by the application's own list ", name: "  Ada  " });

        expect(result).toEqual({ password: " p ", passphrase: " kept by the application's own list ", name: "Ada" });
    });

    test("a subclass's list is matched in any letter case, and a password it no longer names is trimmed", () => {
        const result = new LeavePinsUntrimmed().apply({ pin: " 12 ", cardPIN: " 34 ", password: "  p  " });

        expect(result).toEqual({ pin: " 12 ", cardPIN: " 34 ", password: "p" });
    });

    test("a subclass with an empty list trims every field, the password among them", () => {
        expect(new TrimEverything().apply({ password: "  p  ", user: { password: "  q  " } })).toEqual({ password: "p", user: { password: "q" } });
    });

    test("the default list names only password", () => {
        expect(TrimStrings.DEFAULT_NEVER_TRIMMED_NAMES).toEqual(["password"]);
    });
});
