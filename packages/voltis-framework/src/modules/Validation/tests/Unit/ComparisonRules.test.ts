import { describe, expect, test } from "bun:test";

import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * `.equalTo(...)` and `.notEqualTo(...)` are universal — inherited from
 * `FieldValidator` and work on every field type. This file pins their
 * cross-type behaviour and their interaction with `v.ref(...)`.
 */
describe("Universal comparison rules (.equalTo / .notEqualTo)", () => {
    describe(".equalTo(literal) — string fields", () => {
        test("passes when the value matches the literal", async () => {
            const schema = v.schema({
                role: v.string().required().equalTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ role: "admin" });

            expect(result.success).toBe(true);
        });

        test("fails with a clear default message when the value differs", async () => {
            const schema = v.schema({
                role: v.string().required().equalTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ role: "user" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().role).toBe("Must equal admin.");
            }
        });
    });

    describe(".equalTo(literal) — number fields", () => {
        test("compares numbers with strict equality", async () => {
            const schema = v.schema({
                version: v.number().required().equalTo(2),
            });

            expect((await schema.validateWithoutThrow({ version: 2 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ version: 3 })).success).toBe(false);
        });
    });

    describe(".equalTo(literal) — boolean fields", () => {
        test("compares booleans with strict equality", async () => {
            const schema = v.schema({
                accepted: v.boolean().required().equalTo(true),
            });

            expect((await schema.validateWithoutThrow({ accepted: true })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ accepted: false })).success).toBe(false);
        });
    });

    describe(".equalTo(literal) — date fields", () => {
        test("compares Date instances by getTime(), not by reference", async () => {
            // Two distinct Date instances with the same millis must compare equal.
            const schema = v.schema({
                when: v.date().required().equalTo(new Date("2026-06-15T00:00:00Z")),
            });

            const result = await schema.validateWithoutThrow({ when: new Date("2026-06-15T00:00:00Z") });

            expect(result.success).toBe(true);
        });

        test("dates that differ by even one millisecond are not equal", async () => {
            const schema = v.schema({
                when: v.date().required().equalTo(new Date("2026-06-15T00:00:00.000Z")),
            });

            const result = await schema.validateWithoutThrow({ when: new Date("2026-06-15T00:00:00.001Z") });

            expect(result.success).toBe(false);
        });
    });

    describe(".equalTo(v.ref('path')) — cross-field equality", () => {
        test("the canonical password-confirmation pattern", async () => {
            const schema = v.schema({
                password:        v.string().required().min(8),
                passwordConfirm: v.string().required().equalTo(v.ref("password")),
            });

            const ok = await schema.validateWithoutThrow({
                password:        "supersecret",
                passwordConfirm: "supersecret",
            });
            const fail = await schema.validateWithoutThrow({
                password:        "supersecret",
                passwordConfirm: "typo",
            });

            expect(ok.success).toBe(true);
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                // Refs render as their path in the default message.
                expect(fail.errors.first().passwordConfirm).toBe("Must equal password.");
            }
        });

        test("a ref pointing at a missing field produces a clear 'cannot compare' message", async () => {
            const schema = v.schema({
                primary:   v.string().optional(),
                secondary: v.string().required().equalTo(v.ref("primary")),
            });

            const result = await schema.validateWithoutThrow({ secondary: "anything" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().secondary).toContain("primary");
            }
        });
    });

    describe(".notEqualTo(literal)", () => {
        test("passes when the value differs from the literal", async () => {
            const schema = v.schema({
                username: v.string().required().notEqualTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ username: "guest" });

            expect(result.success).toBe(true);
        });

        test("fails when the value equals the disallowed literal", async () => {
            const schema = v.schema({
                username: v.string().required().notEqualTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ username: "admin" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().username).toBe("Must not equal admin.");
            }
        });
    });

    describe(".notEqualTo(v.ref('path')) — cross-field inequality", () => {
        test("rejects a value equal to the referenced field", async () => {
            const schema = v.schema({
                oldPassword: v.string().required(),
                newPassword: v.string().required().notEqualTo(v.ref("oldPassword")),
            });

            const fail = await schema.validateWithoutThrow({
                oldPassword: "same-as-old",
                newPassword: "same-as-old",
            });
            const ok = await schema.validateWithoutThrow({
                oldPassword: "old-one",
                newPassword: "new-one",
            });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().newPassword).toBe("Must not equal oldPassword.");
            }
            expect(ok.success).toBe(true);
        });

        test("passes when the referenced field is absent — asymmetric with .equalTo by design", async () => {
            // The two rules answer different questions when the
            // reference resolves to undefined/null:
            //
            //  - `.equalTo(v.ref('x'))` fails — "equal to a missing
            //    reference" is never satisfiable, so we surface a
            //    clear "Cannot compare to :reference" message.
            //  - `.notEqualTo(v.ref('x'))` passes — there is no
            //    value to collide with, so the inequality is
            //    vacuously satisfied.
            //
            // This test pins the asymmetry so a future maintainer
            // can't silently "fix" `NotEqualToRule` to mirror
            // `EqualToRule`'s pattern. The inline comment in
            // `ComparisonRules.ts` explains the intent; this test
            // is the executable backstop.
            const schema = v.schema({
                oldPassword: v.string().optional(),
                newPassword: v.string().required().notEqualTo(v.ref("oldPassword")),
            });

            // `oldPassword` omitted entirely — the ref resolves to
            // undefined. `.notEqualTo` should pass without erroring,
            // because the inequality has nothing to collide with.
            const result = await schema.validateWithoutThrow({
                newPassword: "any-value",
            });

            expect(result.success).toBe(true);
        });

        test("companion contract — .equalTo(v.ref('absent')) fails with the documented message (pinned alongside the asymmetry)", async () => {
            // Mirror pin for the OTHER half of the contract. If a
            // future change accidentally symmetrised both rules
            // toward "pass on absent ref", this test would catch
            // the EqualToRule side; the test above would catch the
            // NotEqualToRule side. The two tests together lock in
            // the documented asymmetry from both directions.
            const schema = v.schema({
                password:        v.string().optional(),
                passwordConfirm: v.string().required().equalTo(v.ref("password")),
            });

            const result = await schema.validateWithoutThrow({
                passwordConfirm: "any-value",
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().passwordConfirm).toBe(
                    "Cannot compare to password because it is not provided."
                );
            }
        });
    });

    describe("custom messages on comparison rules", () => {
        test(".message() overrides the default failure text and respects :reference", async () => {
            const schema = v.schema({
                passwordConfirm: v.string()
                    .required()
                    .equalTo(v.ref("password"))
                    .message("Confirmation does not match :reference."),
                password: v.string().required(),
            });

            const result = await schema.validateWithoutThrow({
                password:        "supersecret",
                passwordConfirm: "typo",
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().passwordConfirm).toBe("Confirmation does not match password.");
            }
        });
    });
});
