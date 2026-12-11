import { describe, expect, test } from "bun:test";

import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * Per-rule coverage for `PasswordField`. The schema-level happy path
 * (the full `.min(12).letters().mixedCase().numbers().symbols()` combo)
 * is covered in `SchemaValidator.test.ts`; this file pins each
 * composition rule independently.
 */
describe("PasswordField", () => {
    describe(".min(n) — length minimum", () => {
        test("rejects values shorter than the threshold", async () => {
            const schema = v.schema({ password: v.password().required().min(8) });

            const result = await schema.validateWithoutThrow({ password: "short" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().password).toBe("Must be at least 8 characters.");
            }
        });

        test("accepts values at the exact threshold", async () => {
            const schema = v.schema({ password: v.password().required().min(8) });

            const result = await schema.validateWithoutThrow({ password: "exactly8" });

            expect(result.success).toBe(true);
        });
    });

    describe(".letters() — at least one letter", () => {
        test("rejects an all-digit password", async () => {
            const schema = v.schema({ password: v.password().required().letters() });

            const result = await schema.validateWithoutThrow({ password: "12345678" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().password).toBe("Must contain at least one letter.");
            }
        });

        test("accepts a password with at least one ASCII letter (either case)", async () => {
            const schema = v.schema({ password: v.password().required().letters() });

            expect((await schema.validateWithoutThrow({ password: "a1234567" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ password: "Z1234567" })).success).toBe(true);
        });
    });

    describe(".mixedCase() — both upper and lower", () => {
        test("rejects an all-uppercase password", async () => {
            const schema = v.schema({ password: v.password().required().mixedCase() });

            const result = await schema.validateWithoutThrow({ password: "ALLCAPS123" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().password).toBe("Must contain both upper and lower case letters.");
            }
        });

        test("rejects an all-lowercase password", async () => {
            const schema = v.schema({ password: v.password().required().mixedCase() });

            expect((await schema.validateWithoutThrow({ password: "alllower123" })).success).toBe(false);
        });

        test("accepts a password with at least one of each case", async () => {
            const schema = v.schema({ password: v.password().required().mixedCase() });

            expect((await schema.validateWithoutThrow({ password: "MixedCase" })).success).toBe(true);
        });
    });

    describe(".numbers() — at least one digit", () => {
        test("rejects letter-only passwords", async () => {
            const schema = v.schema({ password: v.password().required().numbers() });

            const result = await schema.validateWithoutThrow({ password: "lettersOnly" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().password).toBe("Must contain at least one digit.");
            }
        });

        test("accepts a password with at least one digit anywhere", async () => {
            const schema = v.schema({ password: v.password().required().numbers() });

            expect((await schema.validateWithoutThrow({ password: "letters1" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ password: "1letters" })).success).toBe(true);
        });
    });

    describe(".symbols() — at least one symbol", () => {
        test("rejects alphanumeric-only passwords", async () => {
            const schema = v.schema({ password: v.password().required().symbols() });

            const result = await schema.validateWithoutThrow({ password: "letters123" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().password).toBe("Must contain at least one symbol.");
            }
        });

        test("accepts a password with at least one non-alphanumeric, non-whitespace character", async () => {
            const schema = v.schema({ password: v.password().required().symbols() });

            expect((await schema.validateWithoutThrow({ password: "letters1!" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ password: "p@ssword1" })).success).toBe(true);
        });

        test("whitespace alone does NOT satisfy .symbols() (the symbol class excludes \\s)", async () => {
            const schema = v.schema({ password: v.password().required().symbols() });

            const result = await schema.validateWithoutThrow({ password: "letters 1" });

            expect(result.success).toBe(false);
        });
    });

    describe("the canonical full combo", () => {
        test("a strong password passing all five composition checks validates", async () => {
            const schema = v.schema({
                password: v.password().required().min(12).letters().mixedCase().numbers().symbols(),
            });

            const result = await schema.validateWithoutThrow({ password: "Sup3r$ecretP@ss" });

            expect(result.success).toBe(true);
        });

        test("a weak password produces every failed rule's message (no implicit bail)", async () => {
            const schema = v.schema({
                password: v.password().required().min(12).letters().mixedCase().numbers().symbols(),
            });

            const result = await schema.validateWithoutThrow({ password: "weak" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                // Every failing rule should land its message — proves there's no
                // implicit bail on PasswordField.
                const messages = result.errors.all().password ?? [];
                expect(messages.length).toBeGreaterThanOrEqual(3);
            }
        });
    });

    describe("type check", () => {
        test("a non-string value is rejected with a clear type error", async () => {
            const schema = v.schema({ password: v.password().required() });

            const result = await schema.validateWithoutThrow({ password: 12345678 });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().password).toBe("The password field must be a string.");
            }
        });
    });
});
