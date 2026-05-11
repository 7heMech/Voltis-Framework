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
});
