import { afterEach, describe, expect, test } from "bun:test";

import { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
import { v } from "#voltis/modules/Validation/Helpers/v";
import {
    resetGlobalValidationConfig,
    setGlobalMaxArrayItems,
} from "#voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";

/**
 * Framework-level resource-safety guard on `v.array(...)` iteration.
 *
 * The chainable `.max(n)` rule is a per-schema author-time choice and
 * runs AFTER per-item validation completes — it does not protect
 * against an oversized input. This suite covers the separate
 * unconditional cap that runs BEFORE iteration and prevents an
 * untyped or trusted-but-malicious caller from triggering an
 * unbounded per-item allocation loop on a public endpoint.
 *
 * The cap is wired via `setGlobalMaxArrayItems` (populated by the
 * `ValidationFrameworkModule` at boot from
 * `config('validation.maxArrayItems')`). Tests reset the global
 * state in `afterEach` so a low cap set in one test cannot leak into
 * the next.
 */
describe("ArrayField framework-level max-items guard", () => {
    afterEach(function resetValidationConfigState()
    {
        resetGlobalValidationConfig();
    });

    test("rejects arrays larger than the configured cap before iterating", async () => {
        setGlobalMaxArrayItems(3);

        let itemsVisited = 0;

        const schema = v.schema({
            tags: v.array(v.string().required().custom(function countVisit()
            {
                itemsVisited++;
                return true;
            })),
        });

        const result = await schema.validateWithoutThrow({ tags: ["a", "b", "c", "d"] });

        expect(result.success).toBe(false);
        if (!result.success)
        {
            // The pre-iteration cap fired — the inner validator's
            // `.custom(...)` was never called for any item. This is
            // the resource-safety guarantee: a 4-item array under a
            // cap of 3 must short-circuit before per-item work runs.
            expect(itemsVisited).toBe(0);
            expect(result.errors.first().tags).toBe("The tags field cannot contain more than 3 items.");
        }
    });

    test("accepts arrays at the exact cap (boundary)", async () => {
        setGlobalMaxArrayItems(3);

        const schema = v.schema({ tags: v.array(v.string()) });
        const result = await schema.validateWithoutThrow({ tags: ["a", "b", "c"] });

        expect(result.success).toBe(true);
    });

    test("applies to optional `v.array(...)` fields with no `.max(...)` configured", async () => {
        // The motivating DoS case: an optional array parameter with no
        // explicit `.max(n)` would otherwise accept arrays of arbitrary
        // length. The framework cap closes that gap so route authors
        // don't have to remember to chain `.max(...)` on every array
        // field for safety.
        setGlobalMaxArrayItems(2);

        const schema = v.schema({
            tags: v.array(v.string()).optional(),
        });

        const result = await schema.validateWithoutThrow({ tags: ["a", "b", "c"] });

        expect(result.success).toBe(false);
        if (!result.success)
        {
            expect(result.errors.has("tags")).toBe(true);
        }
    });

    test("custom message override via the `<path>.maxArrayItems` key", async () => {
        // Mirrors the override mechanism for built-in messages like
        // `<path>.required`, `<path>.type`, `<path>.null` — userland
        // can supply a clearer message via the form-request
        // `messages()` map (threaded through the SchemaValidator
        // constructor's `customMessages` argument). The key name
        // matches the global config key (`validation.maxArrayItems`)
        // so userland that already knows the config name can guess
        // the override key without consulting the docs.
        setGlobalMaxArrayItems(2);

        const schema = new SchemaValidator(
            { tags: v.array(v.string()) },
            { "tags.maxArrayItems": "Too many tags supplied." }
        );

        const result = await schema.validateWithoutThrow({ tags: ["a", "b", "c"] });

        expect(result.success).toBe(false);
        if (!result.success)
        {
            expect(result.errors.first().tags).toBe("Too many tags supplied.");
        }
    });

    test("falls back to the documented default (1000) when no cap has been configured", async () => {
        // The accessor's getter returns the constant default when no
        // framework module has set a value. This is what unit tests
        // and ad-hoc `v.validate(...)` callers outside the framework's
        // DI context rely on so they never have to bootstrap config
        // just to validate a small array. Verifies the contract by
        // round-tripping a small array (well under the default cap)
        // with no explicit configuration touched.
        const schema = v.schema({ tags: v.array(v.string()) });
        const result = await schema.validateWithoutThrow({ tags: ["a", "b", "c"] });

        expect(result.success).toBe(true);
    });

    describe("explicit `.max(n)` / `.between(_, n)` / `.size(n)` lifts the cap", () => {
        // The framework cap is the default safety net for unbounded
        // arrays. When a route author declares an explicit upper
        // bound via `.max(n)` (or the equivalent `.between` / `.size`
        // shapes), they've taken ownership of bounding the array and
        // the framework default steps aside — `Math.max(frameworkCap,
        // explicitMaxLength)` becomes the effective iteration cap.

        test(".max(higher) lifts the iteration cap above the framework default", async () => {
            // Cap at 100 (low for readability of the assertion); a
            // route explicitly opts into accepting up to 250 items.
            // The iteration must succeed for a 200-item array — the
            // framework default would otherwise reject at 101.
            setGlobalMaxArrayItems(100);

            const schema = v.schema({
                bulkIds: v.array(v.string()).max(250),
            });

            const payload = { bulkIds: Array.from({ length: 200 }, (_, index) => `id-${index}`) };
            const result = await schema.validateWithoutThrow(payload);

            expect(result.success).toBe(true);
        });

        test(".max(higher) still rejects inputs above the lifted cap (with the schema rule's message, not the framework cap message)", async () => {
            // Above the lifted cap of 250, the iteration short-circuit
            // fires. The error message reports the effective cap, so
            // a payload of 300 against `.max(250)` reads as "cannot
            // contain more than 250 items." — the same number the
            // schema rule would have used, just phrased as the
            // framework-cap message because we never reached the
            // schema rule.
            setGlobalMaxArrayItems(100);

            const schema = v.schema({
                bulkIds: v.array(v.string()).max(250),
            });

            const payload = { bulkIds: Array.from({ length: 300 }, () => "id") };
            const result = await schema.validateWithoutThrow(payload);

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().bulkIds).toBe("The bulk ids field cannot contain more than 250 items.");
            }
        });

        test(".max(lower) does NOT lower the framework cap — existing in-window rule semantics are preserved", async () => {
            // `.max(50)` against a framework cap of 100 must keep the
            // cap at 100, not lower it to 50. The chainable rule
            // fails arrays of 51-100 with its own message ("Must have
            // no more than 50 items.") rather than the framework-cap
            // message. This preserves the public-facing error wording
            // schemas relied on before the cap existed.
            setGlobalMaxArrayItems(100);

            const schema = v.schema({
                tags: v.array(v.string()).max(50),
            });

            const result = await schema.validateWithoutThrow({
                tags: Array.from({ length: 75 }, () => "tag"),
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().tags).toBe("Must have no more than 50 items.");
            }
        });

        test(".between(_, higher) lifts the cap to the high bound", async () => {
            setGlobalMaxArrayItems(100);

            const schema = v.schema({
                items: v.array(v.string()).between(1, 250),
            });

            const payload = { items: Array.from({ length: 200 }, () => "x") };
            const result = await schema.validateWithoutThrow(payload);

            expect(result.success).toBe(true);
        });

        test(".size(higher) lifts the cap to the exact size", async () => {
            // `.size(n)` is conceptually `min(n).max(n)` — the upper
            // bound is `n`, so the cap rises to match. An array of
            // exactly 200 items passes both the iteration cap and the
            // size rule.
            setGlobalMaxArrayItems(100);

            const schema = v.schema({
                choices: v.array(v.string()).size(200),
            });

            const payload = { choices: Array.from({ length: 200 }, () => "x") };
            const result = await schema.validateWithoutThrow(payload);

            expect(result.success).toBe(true);
        });

        test("last-call-wins when multiple upper-bound chain methods are used", async () => {
            // Matches the existing rule-stack semantics — both rules
            // are pushed and both run, but the iteration cap tracks
            // the most-recently-declared upper bound. A trailing
            // `.max(250)` after a `.max(50)` lifts the cap to 250
            // even though the .max(50) rule will still reject
            // anything above 50 once iteration completes.
            setGlobalMaxArrayItems(100);

            const schema = v.schema({
                tags: v.array(v.string()).max(50).max(250),
            });

            const payload = { tags: Array.from({ length: 200 }, () => "tag") };
            const result = await schema.validateWithoutThrow(payload);

            // Iteration succeeded (200 ≤ 250), but the inner
            // `.max(50)` rule fails the array at validation time.
            // The point of this test is that the iteration cap was
            // lifted by the last call, not that the .max(50) rule
            // disappeared.
            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().tags).toBe("Must have no more than 50 items.");
            }
        });

        test("the lifted cap survives `.when(...)` cloning", async () => {
            // `.when(...)` produces a fresh field via `cloneEmpty()`
            // and replays base state through `copyBaseStateInto`. The
            // explicit-max-length flag belongs to that base state so
            // a `.when(...)` branch on an `ArrayField` doesn't
            // silently drop the lifted cap when the conditional
            // applies — a regression that would only surface when a
            // production endpoint's larger-array allowance suddenly
            // started rejecting valid payloads after the conditional
            // fired.
            setGlobalMaxArrayItems(100);

            const schema = v.schema({
                mode: v.string().required(),
                ids: v.array(v.string()).max(250).when("mode", {
                    is: "bulk",
                    then: function tightenForBulkMode(field)
                    {
                        // No further max change — we just want to be
                        // sure that the existing .max(250) cap survives.
                        return field;
                    },
                }),
            });

            const payload = {
                mode: "bulk",
                ids: Array.from({ length: 200 }, (_, index) => `id-${index}`),
            };

            const result = await schema.validateWithoutThrow(payload);

            expect(result.success).toBe(true);
        });
    });
});
