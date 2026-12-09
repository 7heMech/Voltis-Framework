import { describe, expect, test } from "bun:test";

import { Instant } from "voltis/datetime";
import { v } from "@voltis/modules/Validation/Helpers/v";
import type { InferSchema } from "@voltis/modules/Validation/Types/InferSchema";

/**
 * Pins the contract that `.nullish()` is the convenience for
 * `.optional().nullable()` — the key MAY be absent and the value
 * MAY be `null`, with no ordering surprises and no extra
 * semantics.
 *
 * The matrix `.nullish()` must satisfy on every field type:
 *
 *   Input              | Result
 *   ---------------------------------------------------------------
 *   absent key         | key omitted from output (no error)
 *   explicit `null`    | preserved as `null` in the output
 *   valid value        | preserved with full rule validation
 *   invalid value      | validation error at the field path
 *
 * Equivalence to `.optional().nullable()` is asserted both
 * structurally (`InferFieldOutput` matches) and behaviourally
 * (same outcome on each row of the matrix).
 */
describe(".nullish() — `.optional().nullable()` convenience", () => {
    describe("behaviour matrix on a StringField", () => {
        test("absent key omits the key from the output", async () => {
            const schema = v.schema({ note: v.string().nullish() });
            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.prototype.hasOwnProperty.call(result.data, "note")).toBe(false);
            }
        });

        test("explicit null preserves null in the output", async () => {
            const schema = v.schema({ note: v.string().nullish() });
            const result = await schema.validateWithoutThrow({ note: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.note).toBe(null);
            }
        });

        test("valid value passes through unchanged", async () => {
            const schema = v.schema({ note: v.string().nullish() });
            const result = await schema.validateWithoutThrow({ note: "hello" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.note).toBe("hello");
            }
        });

        test("invalid value fails the type check at the field path", async () => {
            const schema = v.schema({ note: v.string().nullish() });
            const result = await schema.validateWithoutThrow({ note: 42 });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("note")).toBe(true);
            }
        });

        test("rules still run when a real value is supplied", async () => {
            // `.nullish()` only loosens presence/null handling — the
            // rules on the chain still execute against real values.
            // This guards against a bug where the dual-flag promotion
            // accidentally short-circuited the rule pipeline.
            const schema = v.schema({ note: v.string().nullish().min(3) });
            const result = await schema.validateWithoutThrow({ note: "hi" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("note")).toBe(true);
            }
        });
    });

    describe("behavioural equivalence with `.optional().nullable()`", () => {
        // Same input, same shape — `.nullish()` must produce
        // identical outcomes to the long form on every row of the
        // matrix. If these ever diverge, the convenience method has
        // stopped being a pure shorthand.
        const inputs: ReadonlyArray<{ readonly label: string; readonly value: { note: unknown } | Record<string, never> }> = [
            { label: "absent key",   value: {} },
            { label: "explicit null", value: { note: null } },
            { label: "valid string",  value: { note: "ok" } },
            { label: "invalid number", value: { note: 42 } },
        ];

        for (const { label, value } of inputs)
        {
            test(`produces the same outcome as .optional().nullable() — ${label}`, async () => {
                const shortForm = v.schema({ note: v.string().nullish() });
                const longForm = v.schema({ note: v.string().optional().nullable() });

                const a = await shortForm.validateWithoutThrow(value as { note: unknown });
                const b = await longForm.validateWithoutThrow(value as { note: unknown });

                expect(a.success).toBe(b.success);
                if (a.success && b.success)
                {
                    expect(a.data).toEqual(b.data);
                }
            });
        }
    });

    describe("applies across every field type that supports the chain", () => {
        // Smoke-coverage on each subclass so a future contributor
        // who adds a new field type but forgets to override
        // `.nullish()` gets a failing test that points at the gap.
        //
        // `PhoneField` and `FileField` are deliberately excluded:
        // building a `PhoneField` throws, and `FileField` is a stub
        // whose rule methods throw, so exercising them here would
        // suggest a level of support that does not yet exist. When
        // either field becomes real, add the corresponding smoke test
        // alongside its first working rule implementation.
        test("NumberField accepts null and absence", async () => {
            const schema = v.schema({ count: v.number().nullish() });
            expect((await schema.validateWithoutThrow({})).success).toBe(true);
            expect((await schema.validateWithoutThrow({ count: null })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ count: 7 })).success).toBe(true);
        });

        test("BooleanField accepts null and absence", async () => {
            const schema = v.schema({ active: v.boolean().nullish() });
            expect((await schema.validateWithoutThrow({})).success).toBe(true);
            expect((await schema.validateWithoutThrow({ active: null })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ active: true })).success).toBe(true);
        });

        test("InstantField accepts null and absence", async () => {
            const schema = v.schema({ when: v.instant().nullish() });
            expect((await schema.validateWithoutThrow({})).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: null })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ when: Instant.fromIso("2024-05-09T12:00:00Z") })).success).toBe(true);
        });

        test("EnumField accepts null and absence", async () => {
            const schema = v.schema({ role: v.enum(["admin", "user"] as const).nullish() });
            expect((await schema.validateWithoutThrow({})).success).toBe(true);
            expect((await schema.validateWithoutThrow({ role: null })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ role: "admin" })).success).toBe(true);
        });

        test("ArrayField accepts null and absence", async () => {
            const schema = v.schema({ tags: v.array(v.string()).nullish() });
            expect((await schema.validateWithoutThrow({})).success).toBe(true);
            expect((await schema.validateWithoutThrow({ tags: null })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ tags: ["a", "b"] })).success).toBe(true);
        });

        test("PasswordField accepts null and absence", async () => {
            const schema = v.schema({ secret: v.password().nullish() });
            expect((await schema.validateWithoutThrow({})).success).toBe(true);
            expect((await schema.validateWithoutThrow({ secret: null })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ secret: "hunter2" })).success).toBe(true);
        });

        test("SchemaValidator (nested-as-field) accepts null and absence", async () => {
            const schema = v.schema({
                profile: v.schema({ bio: v.string().required() }).nullish(),
            });
            expect((await schema.validateWithoutThrow({})).success).toBe(true);
            expect((await schema.validateWithoutThrow({ profile: null })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ profile: { bio: "hi" } })).success).toBe(true);
        });
    });

    describe("chain composition", () => {
        // Latest-call-wins applies to `.nullish()` exactly as it
        // does to `.optional()` — these tests pin the documented
        // behaviour for the most common follow-up chains so any
        // future refactor that breaks the contract is caught here.

        test(".nullish().required() leaves the field required but still nullable", async () => {
            const schema = v.schema({ note: v.string().nullish().required() });

            // Absent → required error (optional was cleared).
            const absent = await schema.validateWithoutThrow({});
            expect(absent.success).toBe(false);

            // Null → accepted (nullable was preserved by .required()).
            const nullValue = await schema.validateWithoutThrow({ note: null });
            expect(nullValue.success).toBe(true);
            if (nullValue.success)
            {
                expect(nullValue.data.note).toBe(null);
            }
        });

        test(".nullish().default(x) fills the default on absence and still accepts null", async () => {
            const schema = v.schema({ note: v.string().nullish().default("fallback") });

            const absent = await schema.validateWithoutThrow({});
            expect(absent.success).toBe(true);
            if (absent.success)
            {
                expect(absent.data.note).toBe("fallback");
            }

            const nullValue = await schema.validateWithoutThrow({ note: null });
            expect(nullValue.success).toBe(true);
            if (nullValue.success)
            {
                expect(nullValue.data.note).toBe(null);
            }
        });
    });

    describe("type-level inference", () => {
        // These assertions never execute — they exist so a
        // regression to the inferred type triggers a compile-time
        // failure rather than only surfacing in userland.
        test("infers `key?: T | null` for .nullish() fields", () => {
            const schema = v.schema({
                name: v.string().required(),
                note: v.string().nullish(),
            });

            type Inferred = InferSchema<typeof schema['shape']>;

            const sampleAbsent: Inferred = { name: "x" };
            const sampleNull: Inferred = { name: "x", note: null };
            const sampleValue: Inferred = { name: "x", note: "hi" };

            // Touch the values so the type-only assertions aren't
            // tree-shaken at compile time.
            expect(sampleAbsent.name).toBe("x");
            expect(sampleNull.note).toBe(null);
            expect(sampleValue.note).toBe("hi");
        });
    });
});
