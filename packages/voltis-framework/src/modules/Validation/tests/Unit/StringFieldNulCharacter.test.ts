import { afterEach, describe, expect, test } from "bun:test";

import type { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import { v } from "#voltis/modules/Validation/Helpers/v";
import {
    resetGlobalValidationConfig,
    setGlobalMaxStringLength,
} from "#voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";

/**
 * A string field's refusal of a NUL character (U+0000). PostgreSQL
 * stores no NUL in text or in a JSON document, so a value holding one
 * passed every rule and failed at the database: the request answered
 * 500, where a 422 belonged. This file pins that `v.string()` refuses
 * a NUL with one error of its own before any rule reads the value,
 * after the size ceiling, under a key a custom message can override;
 * that only the NUL character is refused; that `allowNulCharacter`
 * lets one through and survives a `.when()` branch; and that an
 * array's element is refused at its own path.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the helper below takes a field of any output type and flags.
type AnyField = FieldValidator<any, any, any>;

const NUL_MESSAGE = "The value field must not contain a NUL character.";

async function messagesFor(
    field: AnyField,
    value: unknown,
    customMessages: Readonly<Record<string, string>> = {}
): Promise<Record<string, string[]>>
{
    const result = await v.schema({ value: field }, customMessages).validateWithoutThrow({ value: value });

    return result.success ? {} : result.errors.all();
}

describe("v.string() and a NUL character", () => {
    afterEach(function resetValidationConfigState()
    {
        resetGlobalValidationConfig();
    });

    describe("a value holding one is refused", () => {
        test.each([
            ["alone", "\u0000"],
            ["mid-string", "ab\u0000cd"],
            ["at the start", "\u0000title"],
            ["at the end", "title\u0000"],
            ["more than once", "a\u0000b\u0000c"],
        ])("when the NUL is %s", async (_label, value) => {
            expect(value.includes("\u0000")).toBe(true);
            expect(await messagesFor(v.string(), value)).toEqual({ value: [NUL_MESSAGE] });
        });

        // Regression: the ticket's own schema handed the value back unchanged.
        test("by the field the value would otherwise pass: required, with a length the value fits", async () => {
            expect(await messagesFor(v.string().required().min(2).max(50), "ab\u0000cd")).toEqual({ value: [NUL_MESSAGE] });
        });

        test("before any rule reads it: the one error stands alone, and not even .custom() runs", async () => {
            let customCheckRuns = 0;
            const field = v.string().email().custom(function countRun()
            {
                customCheckRuns++;
                return true;
            });

            expect(await messagesFor(field, "a\u0000@example.com")).toEqual({ value: [NUL_MESSAGE] });
            expect(customCheckRuns).toBe(0);
        });

        test("after the size ceiling: a value too long and holding a NUL gets the ceiling's message", async () => {
            setGlobalMaxStringLength(5);

            expect(await messagesFor(v.string(), "abcde\u0000")).toEqual({
                value: ["The value field cannot be longer than 5 characters."],
            });
        });

        test("under the key nulCharacter, which a custom message overrides", async () => {
            expect(await messagesFor(v.string(), "a\u0000b", { "value.nulCharacter": "Remove the hidden character from :attribute." })).toEqual({
                value: ["Remove the hidden character from value."],
            });
        });

        test("an array's element holding one is refused at its own path", async () => {
            const result = await v.schema({ tags: v.array(v.string()) }).validateWithoutThrow({ tags: ["ok", "b\u0000d"] });

            expect(result.success === false && result.errors.all()).toEqual({
                "tags.1": ["The tags 1 field must not contain a NUL character."],
            });
        });
    });

    describe("what passes", () => {
        test.each([
            ["every other control character", "\u0001\u0009\u001F\u007F"],
            ["the escape a NUL is written as, as plain characters", "\\u0000"],
            ["the empty string", ""],
            ["text with a pair and a combining mark", "smile \u{1F642} cafe\u{301}"],
        ])("%s", async (_label, value) => {
            expect(await messagesFor(v.string(), value)).toEqual({});
        });

        test("a NUL in a field built with allowNulCharacter, which goes on to the field's rules", async () => {
            expect(await messagesFor(v.string({ allowNulCharacter: true }), "a\u0000b")).toEqual({});
            expect(await messagesFor(v.string({ allowNulCharacter: true }).max(2), "a\u0000b")).toEqual({
                value: ["Must be no more than 2 characters."],
            });
        });

        test("allowNulCharacter: false refuses one, as leaving the option out does", async () => {
            expect(await messagesFor(v.string({ allowNulCharacter: false }), "a\u0000b")).toEqual({ value: [NUL_MESSAGE] });
        });

        test("allowNulCharacter is kept by a .when() branch, which builds the field afresh", async () => {
            const schema = v.schema({
                kind: v.string(),
                value: v.string({ allowNulCharacter: true }).when("kind", { is: "long", then: (field) => field.max(10) }),
            });

            const result = await schema.validateWithoutThrow({ kind: "long", value: "a\u0000b" });

            expect(result.success).toBe(true);
        });
    });
});
