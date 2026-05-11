import { describe, expect, test } from "bun:test";

import { v } from "@voltis/modules/Validation/Helpers/v";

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
