import { describe, expect, test } from "bun:test";

import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * Non-uniqueness array rules (`.min`, `.max`, `.between`, `.size`). The
 * dedup behaviour is exhaustively covered in `ArrayUniqueRule.test.ts`;
 * this file pins the length-based rules so a regression on each one
 * doesn't have to be hunted down via integration tests.
 */
describe("ArrayField length rules", () => {
    describe(".min(n) — minimum length", () => {
        test("rejects arrays shorter than the minimum", async () => {
            const schema = v.schema({ tags: v.array(v.string()).min(2) });

            const result = await schema.validateWithoutThrow({ tags: ["one"] });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().tags).toBe("Must have at least 2 items.");
            }
        });

        test("accepts arrays at the exact minimum", async () => {
            const schema = v.schema({ tags: v.array(v.string()).min(2) });

            const result = await schema.validateWithoutThrow({ tags: ["one", "two"] });

            expect(result.success).toBe(true);
        });

        test("an empty array fails when .min(1) is set (the common 'at least one' case)", async () => {
            const schema = v.schema({ tags: v.array(v.string()).min(1) });

            const result = await schema.validateWithoutThrow({ tags: [] });

            expect(result.success).toBe(false);
        });
    });

    describe(".max(n) — maximum length", () => {
        test("rejects arrays longer than the maximum", async () => {
            const schema = v.schema({ tags: v.array(v.string()).max(3) });

            const result = await schema.validateWithoutThrow({ tags: ["1", "2", "3", "4"] });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().tags).toBe("Must have no more than 3 items.");
            }
        });

        test("accepts arrays at the exact maximum", async () => {
            const schema = v.schema({ tags: v.array(v.string()).max(3) });

            const result = await schema.validateWithoutThrow({ tags: ["1", "2", "3"] });

            expect(result.success).toBe(true);
        });

        test("accepts an empty array (no minimum implied by .max alone)", async () => {
            const schema = v.schema({ tags: v.array(v.string()).max(5) });

            const result = await schema.validateWithoutThrow({ tags: [] });

            expect(result.success).toBe(true);
        });
    });

    describe(".between(low, high) — inclusive bounds on length", () => {
        test("accepts lengths at both endpoints and anything in between", async () => {
            const schema = v.schema({ tags: v.array(v.string()).between(2, 4) });

            expect((await schema.validateWithoutThrow({ tags: ["a", "b"] })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ tags: ["a", "b", "c"] })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ tags: ["a", "b", "c", "d"] })).success).toBe(true);
        });

        test("rejects lengths below the lower bound", async () => {
            const schema = v.schema({ tags: v.array(v.string()).between(2, 4) });

            const result = await schema.validateWithoutThrow({ tags: ["a"] });

            expect(result.success).toBe(false);
        });

        test("rejects lengths above the upper bound", async () => {
            const schema = v.schema({ tags: v.array(v.string()).between(2, 4) });

            const result = await schema.validateWithoutThrow({ tags: ["a", "b", "c", "d", "e"] });

            expect(result.success).toBe(false);
        });
    });

    describe(".size(n) — exact length", () => {
        test("accepts arrays of the exact length and rejects every other length", async () => {
            const schema = v.schema({ choices: v.array(v.string()).size(3) });

            expect((await schema.validateWithoutThrow({ choices: ["a", "b", "c"] })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ choices: ["a", "b"] })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ choices: ["a", "b", "c", "d"] })).success).toBe(false);
        });
    });

    describe("type check", () => {
        test("rejects non-array values with the array type error", async () => {
            const schema = v.schema({ tags: v.array(v.string()).min(1) });

            const result = await schema.validateWithoutThrow({ tags: "not-an-array" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().tags).toBe("The tags field must be an array.");
            }
        });
    });

    describe("per-item failures + length rules combine", () => {
        test("an array that's the right length but has invalid items produces only the per-item errors", async () => {
            // The length rule passes (3 items), but two items fail their .min(2) check.
            const schema = v.schema({
                tags: v.array(v.string().required().min(2)).between(1, 5),
            });

            const result = await schema.validateWithoutThrow({ tags: ["ok", "x", "y"] });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags.1")).toBe(true);
                expect(result.errors.has("tags.2")).toBe(true);
                expect(result.errors.has("tags")).toBe(false);
            }
        });
    });

    describe("array-level rule failure is propagated via the explicit outcome contract", () => {
        // Regression suite for the refactor that made `ArrayField`
        // honour `FieldValidationOutcome` from the base
        // `FieldValidator.executeValidation` instead of probing the
        // ErrorBag for side-effects after the array-level rules ran.
        // The new code returns `{ kind: "error" }` directly when the
        // base reports a failure — these tests pin that the outcome
        // flows correctly through the surrounding schema machinery,
        // so a future refactor cannot silently regress detection by
        // dropping or short-circuiting the outcome check.

        test("a failing array-level rule (.min) short-circuits the parent schema's refinements", async () => {
            // Refinements only run when every field reports success
            // during the field walk (see `SchemaValidator.executeValidation`:
            // `anyFieldFailed` short-circuits before `runRefinements`).
            // If `ArrayField` returned `{ kind: "value", ... }` for a
            // .min(3) failure, the parent schema would push the
            // partial-but-invalid array into `validated` and run
            // refinements over it — a refinement watching for the
            // array's contents would observe a value it should never
            // have seen.
            let refinementInvoked = false;
            let refinementSawTags: unknown = undefined;

            const schema = v.schema({
                tags: v.array(v.string().required()).min(3),
            }).refine(function(data)
            {
                refinementInvoked = true;
                refinementSawTags = data.tags;
                return true;
            }, { message: "never fires in this test" });

            const result = await schema.validateWithoutThrow({ tags: ["only-one"] });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags")).toBe(true);
            }
            // The refinement must NOT have run — `ArrayField` reported
            // `{ kind: "error" }` so the schema's field walk bailed
            // before `runRefinements`. Pre-refactor this also held by
            // accident (the side-effect probe happened to fire), but
            // the explicit contract now guarantees it.
            expect(refinementInvoked).toBe(false);
            expect(refinementSawTags).toBeUndefined();
        });

        test("a failing array-level rule (.unique) short-circuits the parent schema's refinements", async () => {
            // Same contract pin as above, exercised via the dedup
            // rule path so both array-rule failure mechanisms (length
            // and uniqueness) are covered by the regression net.
            let refinementInvoked = false;

            const schema = v.schema({
                tags: v.array(v.string().required()).unique(),
            }).refine(function()
            {
                refinementInvoked = true;
                return true;
            }, { message: "never fires in this test" });

            const result = await schema.validateWithoutThrow({ tags: ["dup", "dup"] });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags")).toBe(true);
            }
            expect(refinementInvoked).toBe(false);
        });
    });
});
