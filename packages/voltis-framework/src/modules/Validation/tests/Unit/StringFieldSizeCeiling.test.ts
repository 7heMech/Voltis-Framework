import { afterEach, describe, expect, test } from "bun:test";

import type { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import { v } from "#voltis/modules/Validation/Helpers/v";
import {
    resetGlobalValidationConfig,
    setGlobalMaxStringLength,
} from "#voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";
import { LengthUnit } from "#voltis/modules/Validation/LengthUnit";

/**
 * The string ceiling as an application meets it, through `v.string()`,
 * `v.password()` and `v.schema()`. The ceiling exists so an oversized
 * value is refused with one error before any rule reads it, so this
 * file pins that no rule runs once it refuses, that `.max(n)` and
 * `.size(n)` raise it for their field and nothing lowers it, that
 * `v.string({ maxBytes })` replaces it and refuses a bad option as the
 * field is built, that `.when()` branches keep a field's limits, the
 * messages and their overrides, and that only the string fields have
 * it.
 *
 * Most cases bind a ceiling of 5 with `setGlobalMaxStringLength()`, so
 * the values stay short; the default of 65,536 has cases of its own.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the helpers below take a field of any output type and flags.
type AnyField = FieldValidator<any, any, any>;

const SMALL_CEILING = 5;

async function messagesFor(
    field: AnyField,
    value: unknown,
    customMessages: Readonly<Record<string, string>> = {},
    attributeOverrides: Readonly<Record<string, string>> = {}
): Promise<Record<string, string[]>>
{
    const result = await v.schema({ value: field }, customMessages, attributeOverrides).validateWithoutThrow({ value: value });

    return result.success ? {} : result.errors.all();
}

describe("the string ceiling on v.string() and v.password()", () => {
    afterEach(function resetValidationConfigState()
    {
        resetGlobalValidationConfig();
    });

    describe("it runs before any rule", () => {
        test("a value over the ceiling gets the ceiling's message alone, and no rule runs, not even .custom()", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);
            let customCheckRuns = 0;
            const field = v.string().email().regex(/^a+$/u).custom(function countRun()
            {
                customCheckRuns++;
                return true;
            });

            expect(await messagesFor(field, "abcdef")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
            expect(customCheckRuns).toBe(0);
        });

        test("a value at the ceiling goes on to the field's rules", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);
            let customCheckRuns = 0;
            const field = v.string().custom(function countRun()
            {
                customCheckRuns++;
                return true;
            });

            expect(await messagesFor(field, "abcde")).toEqual({});
            expect(customCheckRuns).toBe(1);
        });

        test("with nothing bound, a field is held to 65,536 characters: 65,536 pass, 65,537 are refused naming 65536", async () => {
            expect(await messagesFor(v.string(), "a".repeat(65_536))).toEqual({});
            expect(await messagesFor(v.string(), "a".repeat(65_537))).toEqual({
                value: ["The value field cannot be longer than 65536 characters."],
            });
        });

        test("v.password() is held to the ceiling as v.string() is, before its composition rules", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.password().min(2).numbers(), "abcdef")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
            expect(await messagesFor(v.password().min(2), "abcde")).toEqual({});
        });

        test("the type check comes first: a number gets the type error, not the ceiling's", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string(), 1_234_567)).toEqual({ value: ["The value field must be a string."] });
        });

        test("an absent optional field and a null nullable field are not measured", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string().optional(), undefined)).toEqual({});
            expect(await messagesFor(v.string().nullable(), null)).toEqual({});
        });

        test("an item of an array of strings over the ceiling is refused at its own path", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.array(v.string()), ["ok", "abcdef"])).toEqual({
                "value.1": ["The value 1 field cannot be longer than 5 characters."],
            });
        });
    });

    describe(".max(n) and .size(n) raise the ceiling for their field", () => {
        test(".max(8) above a ceiling of 5 lets eight characters through, and nine are refused by the ceiling, now 8", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string().max(8), "a".repeat(8))).toEqual({});
            expect(await messagesFor(v.string().max(8), "a".repeat(9))).toEqual({
                value: ["The value field cannot be longer than 8 characters."],
            });
        });

        test(".size(7) above a ceiling of 5 lets seven characters through", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string().size(7), "a".repeat(7))).toEqual({});
        });

        test(".max(n) in bytes raises the ceiling by its number too", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string().max(8, { lengthUnit: LengthUnit.Bytes }), "a".repeat(8))).toEqual({});
        });

        test("a lower .max(2) leaves the ceiling at 5: six characters get the ceiling's message, three get .max's", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string().max(2), "abcdef")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
            expect(await messagesFor(v.string().max(2), "abc")).toEqual({ value: ["Must be no more than 2 characters."] });
        });

        test("the last .max() or .size() decides: .max(8).max(3) is held to the ceiling of 5 again", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string().max(8).max(3), "abcdef")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
        });

        test(".min(n) does not raise the ceiling", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string().min(1), "abcdef")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
        });
    });

    describe("v.string({ maxBytes })", () => {
        test("a value over maxBytes gets the maxBytes message alone, before any rule", async () => {
            let customCheckRuns = 0;
            const field = v.string({ maxBytes: 10 }).email().custom(function countRun()
            {
                customCheckRuns++;
                return true;
            });

            expect(await messagesFor(field, "é".repeat(6))).toEqual({
                value: ["The value field cannot be larger than 10 bytes."],
            });
            expect(customCheckRuns).toBe(0);
        });

        test("a value of exactly maxBytes passes, counted in UTF-8 bytes", async () => {
            expect(await messagesFor(v.string({ maxBytes: 10 }), "é".repeat(5))).toEqual({});
        });

        test("maxBytes replaces the character ceiling: fifty letters pass maxBytes 100 under a ceiling of 5", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string({ maxBytes: 100 }), "a".repeat(50))).toEqual({});
        });

        test("v.string() with no options, or an empty options object, is held to the character ceiling", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string({}), "abcdef")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
            expect(await messagesFor(v.string(undefined), "abcdef")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
        });

        test.each([
            ["zero", 0],
            ["minus one", -1],
            ["negative zero", -0],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["minus Infinity", Number.NEGATIVE_INFINITY],
            ["2 ** 53, past the safe integers", 2 ** 53],
        ])("maxBytes of %s throws as the field is built, naming the value", (_label, badMaxBytes) => {
            expect(() => {
                return v.string({ maxBytes: badMaxBytes });
            }).toThrow(`v.string() received an invalid maxBytes (${String(badMaxBytes)}): it must be a whole number of bytes, at least 1.`);
        });

        test("maxBytes given as a string, which the types refuse, throws as the field is built", () => {
            expect(() => {
                return v.string({ maxBytes: "10" as unknown as number });
            }).toThrow("v.string() received an invalid maxBytes (10)");
        });

        test("maxBytes of 1 and of the largest safe integer are accepted", async () => {
            expect(await messagesFor(v.string({ maxBytes: 1 }), "a")).toEqual({});
            expect(await messagesFor(v.string({ maxBytes: Number.MAX_SAFE_INTEGER }), "a".repeat(70_000))).toEqual({});
        });
    });

    describe(".when() branches keep the field's limits", () => {
        test("a branch keeps a raised ceiling: .max(8) still lets eight characters through when the branch applies", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);
            const schema = v.schema({
                flag: v.boolean(),
                value: v.string().max(8).when("flag", { is: true, then: (field) => field.min(1) }),
            });

            const result = await schema.validateWithoutThrow({ flag: true, value: "a".repeat(8) });

            expect(result.success).toBe(true);
        });

        test("a branch keeps maxBytes: four letters are refused at maxBytes 3 when the branch applies", async () => {
            const schema = v.schema({
                flag: v.boolean(),
                value: v.string({ maxBytes: 3 }).when("flag", { is: true, then: (field) => field.min(1) }),
            });

            const result = await schema.validateWithoutThrow({ flag: true, value: "abcd" });

            expect(result.success).toBe(false);
            if (result.success === false)
            {
                expect(result.errors.all()).toEqual({ value: ["The value field cannot be larger than 3 bytes."] });
            }
        });

        test("a branch can raise the ceiling with a .max() of its own", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);
            const schema = v.schema({
                flag: v.boolean(),
                value: v.string().when("flag", { is: true, then: (field) => field.max(8) }),
            });

            expect((await schema.validateWithoutThrow({ flag: true, value: "a".repeat(8) })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ flag: false, value: "a".repeat(8) })).success).toBe(false);
        });
    });

    describe("messages", () => {
        test("<field>.maxStringLength overrides the ceiling's message", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string(), "abcdef", { "value.maxStringLength": "Keep it short." }))
                .toEqual({ value: ["Keep it short."] });
        });

        test("<field>.maxBytes overrides the byte limit's message", async () => {
            expect(await messagesFor(v.string({ maxBytes: 3 }), "abcd", { "value.maxBytes": "Too large." }))
                .toEqual({ value: ["Too large."] });
        });

        test("a wildcard key overrides the message for every item of an array", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.array(v.string()), ["abcdef"], { "value.*.maxStringLength": "An item is too long." }))
                .toEqual({ "value.0": ["An item is too long."] });
        });

        test(":attribute takes the field's display name", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            expect(await messagesFor(v.string(), "abcdef", {}, { value: "nickname" }))
                .toEqual({ value: ["The nickname field cannot be longer than 5 characters."] });
        });
    });

    describe("only the string fields have the ceiling", () => {
        test("a date field refuses a long value with its own format error", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            const messages = await messagesFor(v.localDate(), "2026-01-01-and-more");

            expect(messages["value"]?.some((message) => message.includes("cannot be longer than"))).toBe(false);
            expect(messages["value"]?.length).toBe(1);
        });

        test("an enum field refuses a long value with its own message", async () => {
            setGlobalMaxStringLength(SMALL_CEILING);

            const messages = await messagesFor(v.enum(["short"] as const), "a much longer value");

            expect(messages["value"]?.some((message) => message.includes("cannot be longer than"))).toBe(false);
        });
    });
});
