import { describe, expect, test } from "bun:test";

import { v } from "#voltis/modules/Validation/Helpers/v";
import { MultipleOfRule } from "#voltis/modules/Validation/Rules/NumberRules";

/** `.integer()`'s message for an integer past the safe-integer range. */
const SAFE_RANGE_MESSAGE = "Must be an integer between -9007199254740991 and 9007199254740991.";

/**
 * Every message `.integer()` gives `value`, or none when it passes. The
 * whole list is compared, so a refusal pins which of the rule's two
 * messages fired, and that it fired alone.
 */
async function integerMessagesFor(value: number): Promise<readonly string[]>
{
    const result = await v.schema({ count: v.number().required().integer() }).validateWithoutThrow({ count: value });

    return result.success ? [] : result.errors.all()["count"] ?? [];
}

/**
 * Per-rule coverage for `NumberField`. The schema-level happy-path
 * cases are tested in `SchemaValidator.test.ts`; this file drills into
 * each chain method independently so a regression in `.integer()`
 * (etc.) is pinpointed without grepping the integration tests.
 */
describe("NumberField", () => {
    describe("type check", () => {
        test("a string that looks like a number is rejected (no coercion)", async () => {
            const schema = v.schema({ age: v.number().required() });

            const result = await schema.validateWithoutThrow({ age: "42" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().age).toBe("The age field must be a number.");
            }
        });

        test("NaN is rejected at the type check (it's typeof === 'number' but not a real number)", async () => {
            const schema = v.schema({ score: v.number().required() });

            const result = await schema.validateWithoutThrow({ score: Number.NaN });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().score).toBe("The score field must be a number.");
            }
        });

        test("Infinity passes the type check by default — only `.finite()` rejects it", async () => {
            const lenient = v.schema({ score: v.number().required() });
            const strict = v.schema({ score: v.number().required().finite() });

            const lenientResult = await lenient.validateWithoutThrow({ score: Number.POSITIVE_INFINITY });
            const strictResult = await strict.validateWithoutThrow({ score: Number.POSITIVE_INFINITY });

            expect(lenientResult.success).toBe(true);
            expect(strictResult.success).toBe(false);
            if (!strictResult.success)
            {
                expect(strictResult.errors.first().score).toBe("Must be a finite number.");
            }
        });
    });

    describe(".min / .max / .between (literal bounds)", () => {
        test(".min(n) rejects values below the threshold", async () => {
            const schema = v.schema({ age: v.number().required().min(18) });

            const fail = await schema.validateWithoutThrow({ age: 17 });
            const ok = await schema.validateWithoutThrow({ age: 18 });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().age).toBe("Must be at least 18.");
            }
            expect(ok.success).toBe(true);
        });

        test(".max(n) rejects values above the threshold", async () => {
            const schema = v.schema({ age: v.number().required().max(120) });

            const fail = await schema.validateWithoutThrow({ age: 121 });
            const ok = await schema.validateWithoutThrow({ age: 120 });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().age).toBe("Must be no more than 120.");
            }
            expect(ok.success).toBe(true);
        });

        test(".between(low, high) is inclusive at both ends", async () => {
            const schema = v.schema({ score: v.number().required().between(1, 100) });

            expect((await schema.validateWithoutThrow({ score: 1 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ score: 100 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ score: 0 })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ score: 101 })).success).toBe(false);
        });
    });

    describe(".greaterThan / .lessThan / .greaterThanOrEqual / .lessThanOrEqual", () => {
        test(".greaterThan(n) is strictly greater (n itself fails)", async () => {
            const schema = v.schema({ score: v.number().required().greaterThan(50) });

            expect((await schema.validateWithoutThrow({ score: 50 })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ score: 51 })).success).toBe(true);
        });

        test(".lessThan(n) is strictly less (n itself fails)", async () => {
            const schema = v.schema({ score: v.number().required().lessThan(50) });

            expect((await schema.validateWithoutThrow({ score: 50 })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ score: 49 })).success).toBe(true);
        });

        test(".greaterThanOrEqual(n) accepts equality", async () => {
            const schema = v.schema({ score: v.number().required().greaterThanOrEqual(50) });

            expect((await schema.validateWithoutThrow({ score: 50 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ score: 49 })).success).toBe(false);
        });

        test(".lessThanOrEqual(n) accepts equality", async () => {
            const schema = v.schema({ score: v.number().required().lessThanOrEqual(50) });

            expect((await schema.validateWithoutThrow({ score: 50 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ score: 51 })).success).toBe(false);
        });
    });

    describe(".integer / .finite / .positive / .negative / .multipleOf", () => {
        test(".integer() rejects floats with non-zero decimal parts", async () => {
            const schema = v.schema({ count: v.number().required().integer() });

            expect((await schema.validateWithoutThrow({ count: 3 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ count: 3.0 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ count: 3.5 })).success).toBe(false);
        });

        test(".finite() rejects Infinity but accepts the largest representable number", async () => {
            const schema = v.schema({ score: v.number().required().finite() });

            expect((await schema.validateWithoutThrow({ score: Number.POSITIVE_INFINITY })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ score: Number.NEGATIVE_INFINITY })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ score: Number.MAX_VALUE })).success).toBe(true);
        });

        test(".positive() rejects zero and negative values", async () => {
            const schema = v.schema({ score: v.number().required().positive() });

            expect((await schema.validateWithoutThrow({ score: 1 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ score: 0 })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ score: -1 })).success).toBe(false);
        });

        test(".negative() rejects zero and positive values", async () => {
            const schema = v.schema({ score: v.number().required().negative() });

            expect((await schema.validateWithoutThrow({ score: -1 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ score: 0 })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ score: 1 })).success).toBe(false);
        });

        test(".multipleOf(d) accepts exact multiples and rejects everything else", async () => {
            const schema = v.schema({ count: v.number().required().multipleOf(5) });

            expect((await schema.validateWithoutThrow({ count: 0 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ count: 25 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ count: 26 })).success).toBe(false);
        });
    });

    describe(".integer() — the safe-integer domain", () => {
        // An integer quantity is a safe integer. Past ±(2^53 - 1) a
        // number has already lost integer precision — 9007199254740993
        // parses to 9007199254740992 — and from 1e21 it stringifies in
        // exponent notation, so an id or a count there may not be the
        // value the client sent, or one a consumer can carry. An integer
        // past the range earns a message naming the range; anything that
        // is no integer at all gets the plain integer message.

        test.each([
            ["2^53 - 1 (the largest safe integer)", Number.MAX_SAFE_INTEGER],
            ["-(2^53 - 1) (the smallest safe integer)", Number.MIN_SAFE_INTEGER],
            ["zero", 0],
            ["an ordinary count", 42],
        ])("%s passes", async (_label, value) => {
            expect(await integerMessagesFor(value)).toEqual([]);
        });

        test("-0 passes and is handed back as -0 — it is a safe integer, and the rule normalises nothing", async () => {
            const result = await v.schema({ count: v.number().required().integer() }).validateWithoutThrow({ count: -0 });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.is(result.data.count, -0)).toBe(true);
            }
        });

        test.each([
            ["2^53 (the first integer past the safe range)", 2 ** 53],
            ["-2^53 (the first past it on the negative side)", -(2 ** 53)],
            ["2^53 + 2 (an integer the number holds exactly)", 2 ** 53 + 2],
            ["1e21 (which stringifies in exponent notation)", 1e21],
            ["-1e21", -1e21],
            ["Number.MAX_VALUE (the largest finite number)", Number.MAX_VALUE],
        ])("Regression: %s is refused with the safe-range message, never passed as an integer", async (_label, value) => {
            expect(await integerMessagesFor(value)).toEqual([SAFE_RANGE_MESSAGE]);
        });

        test.each([
            ["a fraction", 1.5],
            ["a negative fraction", -0.5],
            ["0.1 + 0.2", 0.1 + 0.2],
            ["5e-324 (the smallest positive number)", Number.MIN_VALUE],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["-Infinity", Number.NEGATIVE_INFINITY],
        ])("%s is refused with the plain integer message, not the safe-range one", async (_label, value) => {
            expect(await integerMessagesFor(value)).toEqual(["Must be an integer."]);
        });

        test.each([
            ["a fraction", 1.5],
            ["an integer past the safe range", 2 ** 53],
        ])("an override replaces the message for %s — through .message() and through a messages() entry keyed <field>.integer alike — filling :attribute, :min and :max", async (_label, value) => {
            // Both checks report under the one rule name, so one
            // override replaces both messages, and the range
            // placeholders are filled whichever check failed.
            const template = "The :attribute must be a whole number from :min to :max.";
            const overriddenInChain = v.schema({ count: v.number().required().integer().message(template) });
            const overriddenByKey = v.schema({ count: v.number().required().integer() });

            const chainResult = await overriddenInChain.validateWithoutThrow({ count: value });
            const keyResult = await overriddenByKey.runWithMessages({ count: value }, { "count.integer": template }, {}, null);

            const expectedErrors = { count: ["The count must be a whole number from -9007199254740991 to 9007199254740991."] };
            expect(chainResult.success === false && chainResult.errors.all()).toEqual(expectedErrors);
            expect(keyResult.success === false && keyResult.errors.all()).toEqual(expectedErrors);
        });
    });

    describe(".multipleOf — IEEE-754-aware decimal support", () => {
        // Regression for the original bug: the rule used to check
        // `value % divisor !== 0`, which rejected every common
        // decimal multiple because `0.1` (and most decimal
        // fractions) aren't exactly representable in floating point.
        // `0.3 % 0.1` returns ~0.09999999999999998, not 0, so the
        // raw-modulo check wrongly failed nearly every decimal
        // multipleOf rule in production.
        //
        // The fix performs an epsilon-tolerant remainder check that
        // accepts the two valid floating-point shapes of a true
        // multiple (`absRemainder ≈ 0` or `absRemainder ≈ divisor`),
        // scaled by the larger of the operand magnitudes. The
        // suites below pin:
        //  1. Decimal multiples are accepted (the original bug).
        //  2. Negative values are accepted symmetrically.
        //  3. NaN and Infinity are rejected (never multiples).
        //  4. Construction-time guards on the divisor itself.

        describe("decimal multiples — accepts mathematically-valid cases that raw `%` rejects", () => {
            // Each pair is `value === N * divisor` mathematically
            // but produces a non-zero remainder under raw `%` due
            // to floating-point representation error.
            test.each([
                [0.3,  0.1],
                [0.6,  0.1],
                [0.9,  0.1],
                [0.7,  0.1],
                [1.2,  0.1],
                [10.0, 0.1],
                [0.25, 0.05],
                [3.6,  1.2],
                [99.99,0.01],
                [0.1 + 0.2, 0.1],  // the 0.30000000000000004 case
            ])("value=%p, divisor=%p is accepted", async function(value, divisor)
            {
                const schema = v.schema({ value: v.number().required().multipleOf(divisor) });
                const result = await schema.validateWithoutThrow({ value });
                expect(result.success).toBe(true);
            });

            test("a value that isn't actually a multiple still fails", async () => {
                // Sanity check that the tolerance hasn't been
                // widened so far that genuine non-multiples slip
                // through. Values picked because they sit between
                // multiples of 0.1 (3.1 × 0.1 and 3.5 × 0.1) rather
                // than on the 0.1 grid — note that 10.1 IS on the
                // grid (101 × 0.1) and would correctly pass.
                const schema = v.schema({ value: v.number().required().multipleOf(0.1) });

                expect((await schema.validateWithoutThrow({ value: 0.31 })).success).toBe(false);
                expect((await schema.validateWithoutThrow({ value: 0.35 })).success).toBe(false);
                expect((await schema.validateWithoutThrow({ value: 0.555 })).success).toBe(false);
            });
        });

        describe("negative values — symmetric with positive", () => {
            // The wraparound check compares `divisor - Math.abs(remainder)`
            // to the tolerance rather than the un-abs'd
            // `remainder - divisor`. For a negative value like
            // `-0.3 % 0.1`, JavaScript's `%` returns `-0.0999...`,
            // and the un-abs'd form would compute
            // `-0.0999... - 0.1 = -0.1999...` — neither close to
            // zero nor close to divisor, wrongly failing. Taking the
            // absolute value before the wraparound check is what
            // makes the rule symmetric across signs.
            test("negative integer multiple is accepted", async () => {
                const schema = v.schema({ value: v.number().required().multipleOf(5) });
                expect((await schema.validateWithoutThrow({ value: -25 })).success).toBe(true);
            });

            test("negative decimal multiple with FP-haunted remainder is accepted", async () => {
                const schema = v.schema({ value: v.number().required().multipleOf(0.1) });
                expect((await schema.validateWithoutThrow({ value: -0.3 })).success).toBe(true);
                expect((await schema.validateWithoutThrow({ value: -10  })).success).toBe(true);
            });

            test("negative non-multiple still fails", async () => {
                const schema = v.schema({ value: v.number().required().multipleOf(0.1) });
                expect((await schema.validateWithoutThrow({ value: -0.31 })).success).toBe(false);
            });
        });

        describe("non-finite values — never multiples", () => {
            // NaN and Infinity slip through floating-point comparisons
            // (every comparison with NaN evaluates to false) so the
            // rule has to short-circuit them upfront to behave
            // correctly. Without the guard, `NaN > tolerance` is
            // false and `divisor - NaN > tolerance` is also false,
            // which would let NaN masquerade as a valid multiple.
            test("NaN is rejected", async () => {
                const schema = v.schema({ value: v.number().required().multipleOf(0.1) });
                expect((await schema.validateWithoutThrow({ value: Number.NaN })).success).toBe(false);
            });

            test("+Infinity is rejected", async () => {
                const schema = v.schema({ value: v.number().required().multipleOf(0.1) });
                expect((await schema.validateWithoutThrow({ value: Number.POSITIVE_INFINITY })).success).toBe(false);
            });

            test("-Infinity is rejected", async () => {
                const schema = v.schema({ value: v.number().required().multipleOf(0.1) });
                expect((await schema.validateWithoutThrow({ value: Number.NEGATIVE_INFINITY })).success).toBe(false);
            });
        });

        describe("construction-time guards on the divisor", () => {
            // Zero / negative / non-finite divisors are programmer
            // errors in the schema definition, not validation
            // failures at request time. Throwing at construction
            // surfaces them when the schema is wired (loud, early,
            // pointing at the right line) rather than at every
            // incoming request (silent rejection of every value).
            test("zero divisor throws at construction", () => {
                expect(() => new MultipleOfRule(0)).toThrow(/positive, finite/);
            });

            test("negative divisor throws at construction", () => {
                expect(() => new MultipleOfRule(-5)).toThrow(/positive, finite/);
            });

            test("NaN divisor throws at construction", () => {
                expect(() => new MultipleOfRule(Number.NaN)).toThrow(/positive, finite/);
            });

            test("Infinity divisor throws at construction", () => {
                expect(() => new MultipleOfRule(Number.POSITIVE_INFINITY)).toThrow(/positive, finite/);
            });

            test("valid positive integer divisor is accepted", () => {
                expect(() => new MultipleOfRule(5)).not.toThrow();
            });

            test("valid positive sub-integer decimal divisor is accepted", () => {
                // Pins that sub-1 decimal divisors (e.g. 0.1, 0.001)
                // pass the constructor's `positive, finite` guard
                // alongside positive integers.
                expect(() => new MultipleOfRule(0.1)).not.toThrow();
                expect(() => new MultipleOfRule(0.001)).not.toThrow();
            });
        });
    });

    describe("v.ref(...) on numeric comparison rules", () => {
        test(".min(v.ref('floor')) resolves the threshold from the root data", async () => {
            const schema = v.schema({
                floor: v.number().required(),
                score: v.number().required().min(v.ref("floor")),
            });

            const ok = await schema.validateWithoutThrow({ floor: 10, score: 15 });
            const fail = await schema.validateWithoutThrow({ floor: 10, score: 5 });

            expect(ok.success).toBe(true);
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                // Ref renders as the path name in the default message.
                expect(fail.errors.first().score).toBe("Must be at least floor.");
            }
        });

        test(".between(v.ref('low'), v.ref('high')) accepts refs on both bounds", async () => {
            const schema = v.schema({
                low:   v.number().required(),
                high:  v.number().required(),
                score: v.number().required().between(v.ref("low"), v.ref("high")),
            });

            const ok = await schema.validateWithoutThrow({ low: 1, high: 10, score: 5 });
            const fail = await schema.validateWithoutThrow({ low: 1, high: 10, score: 11 });

            expect(ok.success).toBe(true);
            expect(fail.success).toBe(false);
        });
    });

    describe("presence + defaults", () => {
        test("a missing required number field reports the canonical message", async () => {
            const schema = v.schema({ count: v.number().required() });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().count).toBe("The count field is required.");
            }
        });

        test(".default(0) fills in zero when the field is missing (proves falsy defaults aren't lost)", async () => {
            const schema = v.schema({ count: v.number().default(0) });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.count).toBe(0);
            }
        });
    });
});
