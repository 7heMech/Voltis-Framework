import { describe, expect, test } from "bun:test";

import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * Comprehensive coverage for `.when(dependencyPath, spec)`. Pins the
 * literal-`is` form, the predicate-`is` form, the optional
 * `otherwise` branch, multi-`.when()` composition, and the rule that
 * pre-`.when()` chain methods are inherited by the cloned field.
 */
describe(".when(dependencyPath, spec)", () => {
    describe("literal `is` matching", () => {
        test("`is: 'business'` applies `then` only when the dependency equals 'business' (===)", async () => {
            // `.required()` / `.optional()` flip the field's type-level
            // generics, so the `WhenSpec<FieldType>` invariance forces
            // an `as never` cast at the boundary — same trick the
            // framework itself uses in `applyWhenConditions`. Runtime
            // behaviour is what we care about here.
            const schema = v.schema({
                accountType: v.enum(["personal", "business"] as const).required(),
                companyName: v.string().when("accountType", {
                    is: "business",
                    then: function(field) { return field.required().max(255) as never; },
                    otherwise: function(field) { return field.optional() as never; },
                }),
            });

            const ok = await schema.validateWithoutThrow({
                accountType: "business",
                companyName: "Voltis Ltd",
            });
            const failMissingCompany = await schema.validateWithoutThrow({
                accountType: "business",
                // companyName missing — required by the `then` branch
            });
            const okPersonalNoCompany = await schema.validateWithoutThrow({
                accountType: "personal",
                // companyName missing — optional in the `otherwise` branch
            });

            expect(ok.success).toBe(true);
            expect(failMissingCompany.success).toBe(false);
            expect(okPersonalNoCompany.success).toBe(true);
        });

        test("`is` with a literal that's distinct from the dependency value triggers `otherwise`", async () => {
            const schema = v.schema({
                trigger: v.string().required(),
                gated:   v.string().when("trigger", {
                    is: "match-me",
                    then:      function(field) { return field.required().min(5) as never; },
                    otherwise: function(field) { return field.optional() as never; },
                }),
            });

            const triggered = await schema.validateWithoutThrow({ trigger: "match-me", gated: "long-enough" });
            const notTriggered = await schema.validateWithoutThrow({ trigger: "something-else" });

            expect(triggered.success).toBe(true);
            expect(notTriggered.success).toBe(true);
        });
    });

    describe("predicate `is` matching", () => {
        test("a function `is` is invoked with the dependency value and its boolean return decides the branch", async () => {
            const schema = v.schema({
                age:    v.number().required(),
                parent: v.string().when("age", {
                    is: function(value) { return typeof value === "number" && value < 18; },
                    then:      function(field) { return field.required() as never; },
                    otherwise: function(field) { return field.optional() as never; },
                }),
            });

            const minor = await schema.validateWithoutThrow({ age: 12 });
            const adult = await schema.validateWithoutThrow({ age: 30 });

            expect(minor.success).toBe(false);
            if (!minor.success)
            {
                expect(minor.errors.first().parent).toBe("The parent field is required.");
            }
            expect(adult.success).toBe(true);
        });
    });

    describe("omitting `otherwise`", () => {
        test("when `is` doesn't match and `otherwise` is omitted, the original chain (pre-.when) applies", async () => {
            const schema = v.schema({
                trigger: v.string().required(),
                value:   v.string().required().min(3).when("trigger", {
                    is: "strict",
                    then: function(field) { return field.min(10); },
                    // otherwise omitted
                }),
            });

            const strictPath = await schema.validateWithoutThrow({ trigger: "strict", value: "short" });
            const lenientPath = await schema.validateWithoutThrow({ trigger: "anything", value: "okay" });

            expect(strictPath.success).toBe(false);
            expect(lenientPath.success).toBe(true);
        });
    });

    describe("inheritance of pre-.when() chain", () => {
        test("rules pushed BEFORE `.when()` carry into the cloned field on both branches", async () => {
            // `min(2)` is pushed before `.when()` — the `then` callback adds
            // `.max(5)` on top of it; the lenient (default) branch keeps
            // `.min(2)` only.
            const schema = v.schema({
                strict: v.boolean().required(),
                value:  v.string().required().min(2).when("strict", {
                    is: true,
                    then: function(field) { return field.max(5); },
                }),
            });

            const strictTooLong = await schema.validateWithoutThrow({ strict: true, value: "way-too-long" });
            const strictOk = await schema.validateWithoutThrow({ strict: true, value: "ok" });
            const lenientOk = await schema.validateWithoutThrow({ strict: false, value: "way-too-long" });
            const failsMin = await schema.validateWithoutThrow({ strict: false, value: "x" });

            expect(strictTooLong.success).toBe(false);
            expect(strictOk.success).toBe(true);
            expect(lenientOk.success).toBe(true);
            expect(failsMin.success).toBe(false);
        });
    });

    describe("multiple .when() calls compose", () => {
        test("two successive .when() calls each contribute rules when their respective `is` matches", async () => {
            const schema = v.schema({
                a: v.boolean().required(),
                b: v.boolean().required(),
                value: v.string().required()
                    .when("a", { is: true, then: function(field) { return field.min(5); } })
                    .when("b", { is: true, then: function(field) { return field.max(10); } }),
            });

            const bothActive = await schema.validateWithoutThrow({ a: true, b: true, value: "okay" });
            const bothActiveTooShort = await schema.validateWithoutThrow({ a: true, b: true, value: "abc" });
            const onlyAActive = await schema.validateWithoutThrow({ a: true, b: false, value: "this-is-quite-long" });
            const neitherActive = await schema.validateWithoutThrow({ a: false, b: false, value: "x" });

            // a:true,b:true → min(5) + max(10) → 'okay' (4 chars) is too short, valid would be >=5 and <=10
            expect(bothActive.success).toBe(false);
            expect(bothActiveTooShort.success).toBe(false);
            // a:true,b:false → only min(5) applies → 'this-is-quite-long' passes (>=5)
            expect(onlyAActive.success).toBe(true);
            // both off → no extra rules → any string passes
            expect(neitherActive.success).toBe(true);
        });
    });

    describe("conditional .when() on cross-field rule fragments", () => {
        test("`.when()` can layer a v.ref-based comparison rule onto a field", async () => {
            // `secondary` must equal `primary` only when `confirmRequired` is true.
            const schema = v.schema({
                confirmRequired: v.boolean().required(),
                primary:         v.string().required(),
                secondary:       v.string().required().when("confirmRequired", {
                    is: true,
                    then: function(field) { return field.equalTo(v.ref("primary")); },
                }),
            });

            const confirmingMatch = await schema.validateWithoutThrow({
                confirmRequired: true,
                primary:   "same",
                secondary: "same",
            });
            const confirmingMismatch = await schema.validateWithoutThrow({
                confirmRequired: true,
                primary:   "same",
                secondary: "different",
            });
            const notConfirming = await schema.validateWithoutThrow({
                confirmRequired: false,
                primary:   "anything",
                secondary: "different",
            });

            expect(confirmingMatch.success).toBe(true);
            expect(confirmingMismatch.success).toBe(false);
            expect(notConfirming.success).toBe(true);
        });
    });

    describe("missing dependency", () => {
        test("when the dependency path resolves to undefined, `is` literal does NOT match (so `otherwise` runs)", async () => {
            const schema = v.schema({
                trigger: v.string().optional(),
                value:   v.string().when("trigger", {
                    is: "match",
                    then:      function(field) { return field.required() as never; },
                    otherwise: function(field) { return field.optional() as never; },
                }),
            });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
        });
    });
});
