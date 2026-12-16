import { afterEach, describe, expect, test } from "bun:test";

import {
    DEFAULT_MAX_STRING_LENGTH,
    resetGlobalValidationConfig,
    setGlobalMaxStringLength,
} from "#voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";
import { StringLengthCeiling, type StringCeilingLimits } from "#voltis/modules/Validation/Internal/StringLengthCeiling";

/**
 * The size a string field's value may have before any of its rules
 * read it. Without a ceiling, a field with no `.max()` takes whatever
 * the body limit allows (16 MiB by default) into every pattern, database
 * rule and hash after it. This file pins how `StringLengthCeiling`
 * decides: the framework ceiling counted in characters (Unicode code
 * points, never UTF-16 code units or graphemes), raised but never
 * lowered by a field's declared bound, the `maxBytes` option counted in
 * UTF-8 bytes in its place, the message key each refusal carries, and
 * that a value far over a limit is decided at once.
 */
const NO_FIELD_LIMITS: StringCeilingLimits = { maxBytes: null, declaredMaximumLength: null };

// A value this far over every limit must be refused well inside the budget.
const HUGE_VALUE_LENGTH = 16 * 1024 * 1024;
const DECISION_TIME_BUDGET_MS = 100;

function limitsWithDeclaredMaximum(declaredMaximumLength: number): StringCeilingLimits
{
    return { maxBytes: null, declaredMaximumLength: declaredMaximumLength };
}

function limitsWithMaxBytes(maxBytes: number): StringCeilingLimits
{
    return { maxBytes: maxBytes, declaredMaximumLength: null };
}

function millisecondsToDecide(value: string, limits: StringCeilingLimits): number
{
    const start = performance.now();
    StringLengthCeiling.findViolation(value, limits);
    return performance.now() - start;
}

describe("StringLengthCeiling", () => {
    afterEach(function resetValidationConfigState()
    {
        resetGlobalValidationConfig();
    });

    describe("the framework ceiling, in characters", () => {
        test("with nothing bound the ceiling is 65,536 characters: exactly 65,536 passes, one more is refused", () => {
            expect(DEFAULT_MAX_STRING_LENGTH).toBe(65_536);
            expect(StringLengthCeiling.findViolation("a".repeat(65_536), NO_FIELD_LIMITS)).toBeNull();
            expect(StringLengthCeiling.findViolation("a".repeat(65_537), NO_FIELD_LIMITS)).toEqual({
                messageKey: "maxStringLength",
                fallbackMessage: "The :attribute field cannot be longer than 65536 characters.",
            });
        });

        test("the bound setting replaces the default: at a ceiling of 5, five characters pass and six are refused naming 5", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("abcde", NO_FIELD_LIMITS)).toBeNull();
            expect(StringLengthCeiling.findViolation("abcdef", NO_FIELD_LIMITS)?.fallbackMessage)
                .toBe("The :attribute field cannot be longer than 5 characters.");
        });

        test("the empty string passes even the smallest ceiling", () => {
            setGlobalMaxStringLength(1);

            expect(StringLengthCeiling.findViolation("", NO_FIELD_LIMITS)).toBeNull();
        });

        test("an emoji is one character, though it is two UTF-16 code units: five pass a ceiling of 5, six do not", () => {
            setGlobalMaxStringLength(5);
            const fiveEmoji = "\u{1F642}".repeat(5);

            expect(fiveEmoji.length).toBe(10);
            expect(StringLengthCeiling.findViolation(fiveEmoji, NO_FIELD_LIMITS)).toBeNull();
            expect(StringLengthCeiling.findViolation("\u{1F642}".repeat(6), NO_FIELD_LIMITS)).not.toBeNull();
        });

        test("a value exactly twice the ceiling in code units is counted, not refused on its length: five emoji pass, five emoji and one letter do not", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("\u{1F642}".repeat(5), NO_FIELD_LIMITS)).toBeNull();
            expect(StringLengthCeiling.findViolation(`${"\u{1F642}".repeat(5)}a`, NO_FIELD_LIMITS)).not.toBeNull();
            expect(StringLengthCeiling.findViolation("a".repeat(10), NO_FIELD_LIMITS)).not.toBeNull();
        });

        test("a lone surrogate counts as one character", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("\uD800".repeat(5), NO_FIELD_LIMITS)).toBeNull();
            expect(StringLengthCeiling.findViolation("\uD800".repeat(6), NO_FIELD_LIMITS)).not.toBeNull();
        });

        test("a combining mark is a character of its own, so the ceiling counts code points, not graphemes", () => {
            setGlobalMaxStringLength(5);
            // Three graphemes, each a letter and a combining acute accent: six code points.
            const decomposedAccents = "é".repeat(3);

            expect(StringLengthCeiling.findViolation(decomposedAccents, NO_FIELD_LIMITS)).not.toBeNull();
        });

        test("invisible characters count: six zero-width spaces are refused at a ceiling of 5", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("\u200B".repeat(6), NO_FIELD_LIMITS)).not.toBeNull();
            expect(StringLengthCeiling.findViolation("\uFEFF".repeat(5), NO_FIELD_LIMITS)).toBeNull();
        });
    });

    describe("a field's declared bound raises the ceiling and never lowers it", () => {
        test("a declared bound of 8 above a ceiling of 5 lets eight characters through and refuses nine, naming 8", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("a".repeat(8), limitsWithDeclaredMaximum(8))).toBeNull();
            expect(StringLengthCeiling.findViolation("a".repeat(9), limitsWithDeclaredMaximum(8))?.fallbackMessage)
                .toBe("The :attribute field cannot be longer than 8 characters.");
        });

        test("a declared bound of 2 below a ceiling of 5 leaves the ceiling at 5: five characters pass it, six are refused naming 5", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("abcde", limitsWithDeclaredMaximum(2))).toBeNull();
            expect(StringLengthCeiling.findViolation("abcdef", limitsWithDeclaredMaximum(2))?.fallbackMessage)
                .toBe("The :attribute field cannot be longer than 5 characters.");
        });

        test("a declared bound equal to the ceiling changes nothing", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("abcde", limitsWithDeclaredMaximum(5))).toBeNull();
            expect(StringLengthCeiling.findViolation("abcdef", limitsWithDeclaredMaximum(5))).not.toBeNull();
        });
    });

    describe("the maxBytes option, in UTF-8 bytes", () => {
        test("exactly maxBytes passes and one byte more is refused, under the maxBytes key and naming the limit", () => {
            expect(StringLengthCeiling.findViolation("abcde", limitsWithMaxBytes(5))).toBeNull();
            expect(StringLengthCeiling.findViolation("abcdef", limitsWithMaxBytes(5))).toEqual({
                messageKey: "maxBytes",
                fallbackMessage: "The :attribute field cannot be larger than 5 bytes.",
            });
        });

        test.each([
            ["an accented letter, two bytes: five fit in ten", "é".repeat(5), 10, true],
            ["an accented letter, two bytes: six do not fit in ten", "é".repeat(6), 10, false],
            ["a kana, three bytes: three fit in nine", "あ".repeat(3), 9, true],
            ["a kana, three bytes: four do not fit in eleven", "あ".repeat(4), 11, false],
            ["an emoji, four bytes, and three letters fit in seven", "\u{1F642}abc", 7, true],
            ["two emoji, eight bytes, do not fit in seven", "\u{1F642}".repeat(2), 7, false],
            ["a lone surrogate, written as U+FFFD in three bytes, does not fit in two", "\uD800", 2, false],
            ["a lone surrogate fits in three", "\uD800", 3, true],
        ])("%s", (_label, value, maxBytes, fits) => {
            const violation = StringLengthCeiling.findViolation(value, limitsWithMaxBytes(maxBytes));

            expect(violation === null).toBe(fits);
        });

        test("a value whose length decides nothing either way is measured: five accented letters are ten bytes, one over a limit of 9", () => {
            // Five code units: not over 9 on its length, and 15 at three bytes each is over 9, so only a count decides.
            expect(StringLengthCeiling.findViolation("é".repeat(5), limitsWithMaxBytes(9))).not.toBeNull();
            expect(StringLengthCeiling.findViolation("é".repeat(4), limitsWithMaxBytes(9))).toBeNull();
        });

        test("maxBytes takes the place of the character ceiling: fifty letters pass maxBytes 100 under a ceiling of 5", () => {
            setGlobalMaxStringLength(5);

            expect(StringLengthCeiling.findViolation("a".repeat(50), limitsWithMaxBytes(100))).toBeNull();
        });

        test("a maxBytes below the ceiling refuses under its own key, not the ceiling's", () => {
            expect(StringLengthCeiling.findViolation("abcde", limitsWithMaxBytes(4))?.messageKey).toBe("maxBytes");
        });

        test("a declared bound does not raise maxBytes: eleven letters are refused at maxBytes 10 though the field declares 1,000", () => {
            const limits: StringCeilingLimits = { maxBytes: 10, declaredMaximumLength: 1_000 };

            expect(StringLengthCeiling.findViolation("a".repeat(11), limits)?.messageKey).toBe("maxBytes");
        });
    });

    describe("a value far over a limit is decided at once", () => {
        test.each([
            ["16 MiB of letters, against the default ceiling", "a", NO_FIELD_LIMITS],
            ["16 MiB of emoji, against the default ceiling", "\u{1F642}", NO_FIELD_LIMITS],
            ["16 MiB of letters, against maxBytes 1 MiB", "a", limitsWithMaxBytes(1024 * 1024)],
            ["16 MiB of accented letters, against maxBytes 1 MiB", "é", limitsWithMaxBytes(1024 * 1024)],
        ])("%s is refused within the budget", (_label, character, limits) => {
            const hugeValue = character.repeat(HUGE_VALUE_LENGTH / character.length);

            expect(StringLengthCeiling.findViolation(hugeValue, limits)).not.toBeNull();
            expect(millisecondsToDecide(hugeValue, limits)).toBeLessThan(DECISION_TIME_BUDGET_MS);
        });

        test("a value close to the limit, which must be counted, is still decided within the budget", () => {
            // Twice the default ceiling in code units: counted, then refused.
            const nearLimitValue = "a".repeat(DEFAULT_MAX_STRING_LENGTH * 2);

            expect(StringLengthCeiling.findViolation(nearLimitValue, NO_FIELD_LIMITS)).not.toBeNull();
            expect(millisecondsToDecide(nearLimitValue, NO_FIELD_LIMITS)).toBeLessThan(DECISION_TIME_BUDGET_MS);
        });
    });
});
