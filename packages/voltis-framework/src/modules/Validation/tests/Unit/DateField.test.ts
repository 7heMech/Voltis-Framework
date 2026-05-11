import { describe, expect, test } from "bun:test";

import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * Per-rule coverage for `DateField`. Validates ISO parsing, the
 * `.format(token)` escape hatch, every comparison rule, and ref-based
 * comparisons. The schema-level happy paths sit in
 * `SchemaValidator.test.ts`; this file drills into each chain method.
 */
describe("DateField", () => {
    describe("input coercion", () => {
        test("ISO 8601 strings are parsed into Date instances on the validated payload", async () => {
            const schema = v.schema({ when: v.date().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00Z" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(Date);
                expect(result.data.when.toISOString()).toBe("2026-06-15T10:00:00.000Z");
            }
        });

        test("a native Date instance is accepted as-is", async () => {
            const schema = v.schema({ when: v.date().required() });
            const input = new Date("2026-06-15T10:00:00Z");

            const result = await schema.validateWithoutThrow({ when: input });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when.getTime()).toBe(input.getTime());
            }
        });

        test("an invalid Date object (NaN-valued) is rejected", async () => {
            const schema = v.schema({ when: v.date().required() });

            const result = await schema.validateWithoutThrow({ when: new Date("not-a-date") });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid date.");
            }
        });

        test("a malformed string is rejected with the type error", async () => {
            const schema = v.schema({ when: v.date().required() });

            const result = await schema.validateWithoutThrow({ when: "not-a-date" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid date.");
            }
        });

        test("non-string, non-Date input is rejected", async () => {
            const schema = v.schema({ when: v.date().required() });

            const result = await schema.validateWithoutThrow({ when: 1234567890 });

            expect(result.success).toBe(false);
        });
    });

    describe(".format(token) — non-ISO parsing", () => {
        test("a format token parses date-only strings", async () => {
            const schema = v.schema({ when: v.date().required().format("yyyy-MM-dd") });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(Date);
            }
        });

        test("a format token parses non-standard separator formats", async () => {
            const schema = v.schema({ when: v.date().required().format("dd/MM/yyyy HH:mm") });

            const result = await schema.validateWithoutThrow({ when: "15/06/2026 14:30" });

            expect(result.success).toBe(true);
        });

        test("input that doesn't match the configured format is rejected", async () => {
            const schema = v.schema({ when: v.date().required().format("yyyy-MM-dd") });

            // ISO 8601 with time component does NOT match the date-only token.
            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00Z" });

            expect(result.success).toBe(false);
        });
    });

    describe(".after / .before / .afterOrEqual / .beforeOrEqual", () => {
        test(".after(bound) requires strict-after (equal fails)", async () => {
            const schema = v.schema({
                when: v.date().required().after("2026-06-15T00:00:00Z"),
            });

            expect((await schema.validateWithoutThrow({ when: "2026-06-15T00:00:00Z" })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ when: "2026-06-15T00:00:01Z" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: "2026-06-14T23:59:59Z" })).success).toBe(false);
        });

        test(".before(bound) requires strict-before (equal fails)", async () => {
            const schema = v.schema({
                when: v.date().required().before("2026-06-15T00:00:00Z"),
            });

            expect((await schema.validateWithoutThrow({ when: "2026-06-15T00:00:00Z" })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ when: "2026-06-14T23:59:59Z" })).success).toBe(true);
        });

        test(".afterOrEqual(bound) accepts equality", async () => {
            const schema = v.schema({
                when: v.date().required().afterOrEqual("2026-06-15T00:00:00Z"),
            });

            expect((await schema.validateWithoutThrow({ when: "2026-06-15T00:00:00Z" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: "2026-06-14T23:59:59Z" })).success).toBe(false);
        });

        test(".beforeOrEqual(bound) accepts equality", async () => {
            const schema = v.schema({
                when: v.date().required().beforeOrEqual("2026-06-15T00:00:00Z"),
            });

            expect((await schema.validateWithoutThrow({ when: "2026-06-15T00:00:00Z" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: "2026-06-15T00:00:01Z" })).success).toBe(false);
        });

        test(".between(low, high) is inclusive at both ends", async () => {
            const schema = v.schema({
                when: v.date().required().between("2026-06-01T00:00:00Z", "2026-06-30T23:59:59Z"),
            });

            expect((await schema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: "2026-06-01T00:00:00Z" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: "2026-06-30T23:59:59Z" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: "2026-05-31T23:59:59Z" })).success).toBe(false);
            expect((await schema.validateWithoutThrow({ when: "2026-07-01T00:00:00Z" })).success).toBe(false);
        });
    });

    describe("v.ref(...) on date comparisons", () => {
        test(".after(v.ref('startsAt')) enforces strict-after across two date fields", async () => {
            const schema = v.schema({
                startsAt: v.date().required(),
                endsAt:   v.date().required().after(v.ref("startsAt")),
            });

            const ok = await schema.validateWithoutThrow({
                startsAt: "2026-06-15T10:00:00Z",
                endsAt:   "2026-06-15T11:00:00Z",
            });
            const fail = await schema.validateWithoutThrow({
                startsAt: "2026-06-15T11:00:00Z",
                endsAt:   "2026-06-15T10:00:00Z",
            });

            expect(ok.success).toBe(true);
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().endsAt).toBe("Must be after startsAt.");
            }
        });

        test(".between(v.ref('low'), v.ref('high')) resolves both bounds from root", async () => {
            const schema = v.schema({
                low:  v.date().required(),
                high: v.date().required(),
                when: v.date().required().between(v.ref("low"), v.ref("high")),
            });

            const result = await schema.validateWithoutThrow({
                low:  "2026-06-01T00:00:00Z",
                high: "2026-06-30T00:00:00Z",
                when: "2026-06-15T12:00:00Z",
            });

            expect(result.success).toBe(true);
        });

        test("a ref pointing at a missing date field produces a 'cannot compare' message", async () => {
            const schema = v.schema({
                startsAt: v.date().optional(),
                endsAt:   v.date().required().after(v.ref("startsAt")),
            });

            const result = await schema.validateWithoutThrow({
                endsAt: "2026-06-15T11:00:00Z",
                // startsAt is omitted
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                // Refs that resolve to undefined produce a clear "cannot compare" failure.
                expect(result.errors.first().endsAt).toContain("startsAt");
            }
        });
    });

    describe("presence + nullability", () => {
        test(".optional() lets the field be absent without erroring", async () => {
            const schema = v.schema({ when: v.date().optional() });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.prototype.hasOwnProperty.call(result.data, "when")).toBe(false);
            }
        });

        test(".nullable() accepts explicit null", async () => {
            const schema = v.schema({ when: v.date().nullable() });

            const result = await schema.validateWithoutThrow({ when: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBe(null);
            }
        });
    });

    describe("Invalid Date bound — construction-time guard", () => {
        // Regression: passing `new Date("not-a-date")` as a literal
        // bound used to wire the schema cleanly, then crash with an
        // unhandled `RangeError: Invalid Date` on the first incoming
        // request — `placeholders()` on the rule called
        // `describeComparand(bound)`, which called `toISOString()`
        // on the Invalid Date instance, which throws. The crash
        // surfaced as a 500 rather than a clean validation failure
        // and didn't point at the actual mistake (the schema
        // definition).
        //
        // The fix moves the check to the rule constructor, where
        // every comparison rule now throws a descriptive error at
        // chain time — the error fires the moment the schema is
        // wired, so the stack points at the calling code, not at
        // an opaque internal `toISOString` frame.
        //
        // String bounds (`"not-a-date"`) and `v.ref(...)` bounds
        // are deliberately NOT checked at construction — their
        // effective value isn't known until validation runs, and
        // the existing `coerceBound` / ref-resolution paths
        // already surface those as clean "Cannot compare to
        // :reference" rule failures.

        const invalidDate = new Date("not-a-date");
        const validDate   = new Date("2024-01-01T00:00:00Z");

        test(".after(Invalid Date) throws at construction", () => {
            expect(() => v.date().after(invalidDate)).toThrow(/AfterRule received an Invalid Date/);
        });

        test(".before(Invalid Date) throws at construction", () => {
            expect(() => v.date().before(invalidDate)).toThrow(/BeforeRule received an Invalid Date/);
        });

        test(".afterOrEqual(Invalid Date) throws at construction", () => {
            expect(() => v.date().afterOrEqual(invalidDate)).toThrow(/AfterOrEqualRule received an Invalid Date/);
        });

        test(".beforeOrEqual(Invalid Date) throws at construction", () => {
            expect(() => v.date().beforeOrEqual(invalidDate)).toThrow(/BeforeOrEqualRule received an Invalid Date/);
        });

        test(".between(Invalid Date, valid) throws at construction", () => {
            expect(() => v.date().between(invalidDate, validDate)).toThrow(/BetweenDatesRule received an Invalid Date/);
        });

        test(".between(valid, Invalid Date) throws at construction", () => {
            expect(() => v.date().between(validDate, invalidDate)).toThrow(/BetweenDatesRule received an Invalid Date/);
        });

        test("error message names the offending getTime()/NaN and points at the escape hatches", () => {
            // The error is the only signal the developer gets, so
            // it has to name (a) what's wrong, (b) why it's wrong
            // (NaN-time), and (c) how to fix it (parseable Date,
            // ISO string, or `v.ref(...)`). All three pieces are
            // pinned so a future refactor doesn't silently
            // shorten the message.
            try
            {
                v.date().afterOrEqual(invalidDate);
                throw new Error("expected the chain method to throw");
            }
            catch (error)
            {
                const message = (error as Error).message;
                expect(message).toContain("Invalid Date");
                expect(message).toContain("NaN");
                expect(message).toContain("v.ref");
            }
        });

        test("valid Date bound still wires and validates correctly (regression for non-Invalid case)", async () => {
            const schema = v.schema({
                when: v.date().required().afterOrEqual(validDate),
            });

            const ok   = await schema.validateWithoutThrow({ when: new Date("2024-06-01T00:00:00Z") });
            const fail = await schema.validateWithoutThrow({ when: new Date("2023-01-01T00:00:00Z") });

            expect(ok.success).toBe(true);
            expect(fail.success).toBe(false);
        });

        test("string bounds with bad ISO are still deferred to runtime as a rule failure (not a construction error)", async () => {
            // The fix is scoped to Date instances. A string bound
            // that happens to be unparseable continues to follow
            // the existing graceful path — wire the schema, then
            // produce a clean "Cannot compare..." failure on the
            // first request. This test pins that the new
            // construction guard didn't accidentally widen to
            // string inputs.
            expect(() => v.date().afterOrEqual("not-a-date")).not.toThrow();

            const schema = v.schema({ when: v.date().required().afterOrEqual("not-a-date") });
            const result = await schema.validateWithoutThrow({ when: new Date("2024-06-01T00:00:00Z") });

            expect(result.success).toBe(false);
        });
    });
});
