import { describe, expect, test } from "bun:test";

import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * Non-uniqueness array rules (`.min`, `.max`, `.between`, `.size`). The
 * dedup behaviour is exhaustively covered in `ArrayUniqueRule.test.ts`;
 * this file pins the length-based rules so a regression on each one
 * doesn't have to be hunted down via integration tests.
 */

/**
 * A string item that counts the items reaching its custom check — the
 * last step of an item's validation — so a case can pin that an array
 * was refused before any of its items was validated.
 */
function countedStringItem()
{
    let checkedItems = 0;

    return {
        item: v.string().custom(function()
        {
            checkedItems += 1;
            return true;
        }),
        checkedItems: (): number => checkedItems,
    };
}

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

    describe("a declared upper bound refuses a longer array before its items are validated", () => {
        // An item can be costly to check — a database rule runs a query
        // per item — and a declared bound refuses the array whatever its
        // items hold. So the length rules run first, alone, for an array
        // longer than the bound. The counted item pins that no item was
        // validated at all.

        test(".max(n): a longer array fails with the bound's message alone, and no item is validated", async () => {
            const counted = countedStringItem();

            const result = await v.schema({ tags: v.array(counted.item).max(2) }).validateWithoutThrow({ tags: ["a", "b", "c"] });

            expect(result.success === false && result.errors.all()).toEqual({ tags: ["Must have no more than 2 items."] });
            expect(counted.checkedItems()).toBe(0);
        });

        test("items that would fail add nothing — the bound's message is the only error", async () => {
            const schema = v.schema({ tags: v.array(v.string().min(5)).max(2) });

            const result = await schema.validateWithoutThrow({ tags: ["a", "b", "c"] });

            expect(result.success === false && result.errors.all()).toEqual({ tags: ["Must have no more than 2 items."] });
        });

        test(".between(low, high) and .size(n) refuse a longer array the same way", async () => {
            const betweenItem = countedStringItem();
            const sizeItem = countedStringItem();

            const betweenResult = await v.schema({ tags: v.array(betweenItem.item).between(1, 2) }).validateWithoutThrow({ tags: ["a", "b", "c"] });
            const sizeResult = await v.schema({ tags: v.array(sizeItem.item).size(2) }).validateWithoutThrow({ tags: ["a", "b", "c"] });

            expect(betweenResult.success === false && betweenResult.errors.all()).toEqual({ tags: ["Must have between 1 and 2 items."] });
            expect(sizeResult.success === false && sizeResult.errors.all()).toEqual({ tags: ["Must contain exactly 2 items."] });
            expect(betweenItem.checkedItems()).toBe(0);
            expect(sizeItem.checkedItems()).toBe(0);
        });

        test("an array within the bound has every item validated, as before", async () => {
            const counted = countedStringItem();

            const result = await v.schema({ tags: v.array(counted.item).max(3) }).validateWithoutThrow({ tags: ["a", "b", "c"] });

            expect(result.success).toBe(true);
            expect(counted.checkedItems()).toBe(3);
        });

        test("a shorter array under .size(n) still has its items validated before its length fails", async () => {
            const counted = countedStringItem();

            const result = await v.schema({ tags: v.array(counted.item).size(3) }).validateWithoutThrow({ tags: ["a", "b"] });

            expect(result.success === false && result.errors.all()).toEqual({ tags: ["Must contain exactly 3 items."] });
            expect(counted.checkedItems()).toBe(2);
        });

        test("the smallest of several declared bounds applies, whichever is declared first", async () => {
            const smallFirst = countedStringItem();
            const smallLast = countedStringItem();

            const smallFirstResult = await v.schema({ tags: v.array(smallFirst.item).max(2).max(5) }).validateWithoutThrow({ tags: ["a", "b", "c"] });
            const smallLastResult = await v.schema({ tags: v.array(smallLast.item).max(5).max(2) }).validateWithoutThrow({ tags: ["a", "b", "c"] });

            expect(smallFirstResult.success === false && smallFirstResult.errors.all()).toEqual({ tags: ["Must have no more than 2 items."] });
            expect(smallLastResult.success === false && smallLastResult.errors.all()).toEqual({ tags: ["Must have no more than 2 items."] });
            expect(smallFirst.checkedItems()).toBe(0);
            expect(smallLast.checkedItems()).toBe(0);
        });

        test("the refusal keeps the bound's message overrides — .message() and messages() alike", async () => {
            const overriddenInChain = v.schema({ tags: v.array(v.string()).max(2).message("Pick at most :max tags.") });
            const overriddenByKey = v.schema({ tags: v.array(v.string()).max(2) });

            const chainResult = await overriddenInChain.validateWithoutThrow({ tags: ["a", "b", "c"] });
            const keyResult = await overriddenByKey.runWithMessages({ tags: ["a", "b", "c"] }, { "tags.max": "Too many tags." }, {}, null);

            expect(chainResult.success === false && chainResult.errors.all()).toEqual({ tags: ["Pick at most 2 tags."] });
            expect(keyResult.success === false && keyResult.errors.all()).toEqual({ tags: ["Too many tags."] });
        });

        test("a bound declared before .when() carries into the branch, and one declared in the branch applies there", async () => {
            const carriedItem = countedStringItem();
            const branchItem = countedStringItem();

            const carried = v.schema({
                strict: v.boolean(),
                tags: v.array(carriedItem.item).max(2).when("strict", {
                    is: true,
                    then: function(field) { return field.min(1); },
                }),
            });
            const declaredInBranch = v.schema({
                strict: v.boolean(),
                tags: v.array(branchItem.item).when("strict", {
                    is: true,
                    then: function(field) { return field.max(2); },
                }),
            });

            const carriedResult = await carried.validateWithoutThrow({ strict: true, tags: ["a", "b", "c"] });
            const inBranchResult = await declaredInBranch.validateWithoutThrow({ strict: true, tags: ["a", "b", "c"] });

            expect(carriedResult.success === false && carriedResult.errors.all()).toEqual({ tags: ["Must have no more than 2 items."] });
            expect(inBranchResult.success === false && inBranchResult.errors.all()).toEqual({ tags: ["Must have no more than 2 items."] });
            expect(carriedItem.checkedItems()).toBe(0);
            expect(branchItem.checkedItems()).toBe(0);

            // Outside the branch the bound declared in it does not apply: every item is validated.
            expect((await declaredInBranch.validateWithoutThrow({ strict: false, tags: ["a", "b", "c"] })).success).toBe(true);
            expect(branchItem.checkedItems()).toBe(3);
        });
    });
});
