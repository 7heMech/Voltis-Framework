import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import type { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import { v } from "#voltis/modules/Validation/Helpers/v";
import { DateTimeFieldParser } from "#voltis/modules/Validation/Internal/DateTimeFieldParser";
import { StringPatterns } from "#voltis/modules/Validation/Internal/StringPatterns";
import { DataNormaliser } from "#voltis/modules/Validation/Normalisation/DataNormaliser";

/**
 * The time the Validation module's own regular expressions take on
 * input built to make a backtracking pattern slow. A request's
 * validation runs on the event loop, so a pattern whose time grows with
 * the square of its input's length lets one request stop every other
 * request for as long as it runs. This file pins that each built-in
 * pattern, and each date and time field a request reaches, answers a
 * hostile input of 50,000 characters inside a fixed budget. The patterns
 * in `StringPatterns` are read from the object, so a pattern added there
 * is timed without a new case. A pattern an application passes to
 * `.regex()` is the application's own and is not covered.
 */

const HOSTILE_INPUT_LENGTH = 50_000;

/**
 * A pattern whose time is linear answers each hostile input in a few
 * milliseconds, and one whose time is quadratic takes over a second at
 * this length. The budget sits far from both, so a machine loaded by
 * test files running in parallel does not fail a linear pattern.
 */
const PATTERN_TIME_BUDGET_MS = 100;

/**
 * Inputs that make a backtracking pattern retry: a long run of a
 * character a pattern accepts followed by one it refuses, a run of a
 * repeated pair whose boundaries a pattern can split in more than one
 * way, and input that matches almost to its end. Each is built so the
 * match fails late, since a failing match is the one that tries every
 * alternative before giving up.
 */
const HOSTILE_INPUTS: Readonly<Record<string, string>> = {
    "a run of letters then a refused character": "a".repeat(HOSTILE_INPUT_LENGTH) + "!",
    "a run of capitals then a refused character": "A".repeat(HOSTILE_INPUT_LENGTH) + "!",
    "a run of digits then a refused character": "1".repeat(HOSTILE_INPUT_LENGTH) + "!",
    "a run of hex digits then a non-hex letter": "f".repeat(HOSTILE_INPUT_LENGTH) + "g",
    "a run of accented letters then a refused character": "\u00E9".repeat(HOSTILE_INPUT_LENGTH) + "!",
    "a run of hyphens between two letters": "a" + "-".repeat(HOSTILE_INPUT_LENGTH) + "a",
    "letter and dot pairs then an @": "a.".repeat(HOSTILE_INPUT_LENGTH / 2) + "@",
    "letter and hyphen pairs then a hyphen": "a-".repeat(HOSTILE_INPUT_LENGTH / 2) + "-",
    "letter and @ pairs": "a@".repeat(HOSTILE_INPUT_LENGTH / 2),
    "digit and colon pairs then a letter": "1:".repeat(HOSTILE_INPUT_LENGTH / 2) + "x",
    "digit and dot pairs then a letter": "1.".repeat(HOSTILE_INPUT_LENGTH / 2) + "x",
    "hex groups and colons then a non-hex letter": "ffff:".repeat(HOSTILE_INPUT_LENGTH / 5) + "g",
    "an email address that fails at its last character": "a".repeat(HOSTILE_INPUT_LENGTH / 2) + "@" + "a".repeat(HOSTILE_INPUT_LENGTH / 2) + "!",
    "an email address with many labels and a trailing hyphen": "a@" + "a.".repeat(HOSTILE_INPUT_LENGTH / 2) + "-",
    "a run of open brackets then a letter": "[".repeat(HOSTILE_INPUT_LENGTH) + "x",
    "bracket and letter pairs then a closing bracket that is not last": "[a".repeat(HOSTILE_INPUT_LENGTH / 2) + "]x",
    "a dot, a run of digits, then a letter": "." + "1".repeat(HOSTILE_INPUT_LENGTH) + "x",
    "dot and digit pairs then a letter": ".1".repeat(HOSTILE_INPUT_LENGTH / 2) + "x",
    "space and tab pairs then a letter": " \t".repeat(HOSTILE_INPUT_LENGTH / 2) + "x",
};

async function measureMilliseconds(work: () => unknown): Promise<number>
{
    const startedAt = performance.now();
    await work();
    return performance.now() - startedAt;
}

/**
 * Runs `runPattern` over every hostile input and names each one that
 * took longer than the budget, with its time, so a failure says which
 * shape is slow.
 */
async function hostileInputsOverBudget(runPattern: (input: string) => unknown): Promise<string[]>
{
    const slowInputs: string[] = [];

    for (const [inputName, input] of Object.entries(HOSTILE_INPUTS))
    {
        const elapsedMs = await measureMilliseconds(() => runPattern(input));

        if (elapsedMs > PATTERN_TIME_BUDGET_MS)
        {
            slowInputs.push(`${inputName} (${Math.round(elapsedMs)}ms)`);
        }
    }

    return slowInputs;
}

/**
 * Every date and time field, with each option that sends input through
 * a pattern of its own: `precision: "seconds"` through a check for a
 * fractional second, `requireZoneSuffix` through the zone-bracket check,
 * and `format` through the parse with a format token.
 */
const DATE_TIME_FIELDS: ReadonlyArray<readonly [string, () => FieldValidator<unknown, boolean, boolean>]> = [
    ["v.localDate()", () => v.localDate()],
    ["v.localDate({ format })", () => v.localDate({ format: "dd/MM/yyyy" })],
    ["v.localTime({ precision: \"seconds\" })", () => v.localTime({ precision: "seconds" })],
    ["v.localDateTime({ precision: \"seconds\" })", () => v.localDateTime({ precision: "seconds" })],
    ["v.instant({ precision: \"seconds\" })", () => v.instant({ precision: "seconds" })],
    ["v.instant({ format })", () => v.instant({ format: "dd/MM/yyyy HH:mm" })],
    ["v.zonedDateTime()", () => v.zonedDateTime()],
    ["v.zonedDateTime({ requireZoneSuffix: true })", () => v.zonedDateTime({ requireZoneSuffix: true })],
    ["v.zonedDateTime({ format })", () => v.zonedDateTime({ format: "dd/MM/yyyy HH:mm" })],
    ["v.duration()", () => v.duration()],
];

describe("Built-in validation patterns on input built to make backtracking slow", () =>
{
    beforeAll(() =>
    {
        // A field with a format token reads `app.locale`, and the zoned
        // parse reads the default zone, both through config().
        const repository = installTestConfigRepository();
        repository.set("app.locale", "en-GB");
        repository.set("app.timezone", "UTC");
    });

    afterAll(() =>
    {
        clearGlobalConfigState();
    });

    describe("StringPatterns", () =>
    {
        test.each(Object.entries(StringPatterns))("%s answers every hostile input inside the budget", async (_patternName, pattern) =>
        {
            expect(await hostileInputsOverBudget((input) => pattern.test(input))).toEqual([]);
        });
    });

    describe("the zone-bracket suffix check", () =>
    {
        test("hasZoneBracket() answers every hostile input inside the budget", async () =>
        {
            expect(await hostileInputsOverBudget((input) => DateTimeFieldParser.hasZoneBracket(input))).toEqual([]);
        });

        test("parseToZonedDateTime() answers every hostile input inside the budget", async () =>
        {
            const parseAgainstFormat = (input: string) => DateTimeFieldParser.parseToZonedDateTime(input, "dd/MM/yyyy HH:mm");

            expect(await hostileInputsOverBudget(parseAgainstFormat)).toEqual([]);
        });

        test("a field of open brackets is refused by v.zonedDateTime({ requireZoneSuffix: true }) inside the budget, by the bracket check", async () =>
        {
            // Regression: the zone name's pattern also accepted `[`, so the
            // check retried from every `[` in the input, and 50,000 of them
            // took over a second.
            const schema = v.schema({ when: v.zonedDateTime({ requireZoneSuffix: true }).required() });
            const openBrackets = "[".repeat(HOSTILE_INPUT_LENGTH);

            const startedAt = performance.now();
            const result = await schema.validateWithoutThrow({ when: openBrackets });
            const elapsedMs = performance.now() - startedAt;

            expect(elapsedMs).toBeLessThan(PATTERN_TIME_BUDGET_MS);
            expect(result.success).toBe(false);

            if (result.success === true)
            {
                throw new Error("unreachable");
            }

            expect(result.errors.all().when).toEqual(["The when field must be a valid zoned datetime."]);
        });
    });

    describe("date and time fields, through the schema a request is validated against", () =>
    {
        test.each(DATE_TIME_FIELDS)("%s answers every hostile input inside the budget", async (_fieldName, buildField) =>
        {
            const schema = v.schema({ when: buildField() });
            const validateField = (input: string) => schema.validateWithoutThrow({ when: input });

            expect(await hostileInputsOverBudget(validateField)).toEqual([]);
        });
    });

    describe("DataNormaliser", () =>
    {
        test("collapseWhitespace() answers every hostile input inside the budget", async () =>
        {
            const collapseWhitespace = (input: string) => new DataNormaliser({ name: input }).collapseWhitespace("name").toResult();

            expect(await hostileInputsOverBudget(collapseWhitespace)).toEqual([]);
        });
    });
});
