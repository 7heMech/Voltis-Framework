import { describe, expect, test } from "bun:test";

import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * `BooleanField` and `EnumField` have small public surfaces — these
 * tests pin their type-narrowing behaviour and explicit no-coercion
 * stance.
 */
describe("BooleanField", () => {
    describe("type check (strict, no coercion)", () => {
        test("accepts raw booleans", async () => {
            const schema = v.schema({ accepted: v.boolean().required() });

            expect((await schema.validateWithoutThrow({ accepted: true })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ accepted: false })).success).toBe(true);
        });

        test("rejects the string 'true' (no truthy/falsy coercion)", async () => {
            const schema = v.schema({ accepted: v.boolean().required() });

            const result = await schema.validateWithoutThrow({ accepted: "true" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().accepted).toBe("The accepted field must be a boolean.");
            }
        });

        test("rejects the number 1 (no truthy coercion)", async () => {
            const schema = v.schema({ accepted: v.boolean().required() });

            const result = await schema.validateWithoutThrow({ accepted: 1 });

            expect(result.success).toBe(false);
        });

        test("rejects null when not .nullable()", async () => {
            const schema = v.schema({ accepted: v.boolean().required() });

            const result = await schema.validateWithoutThrow({ accepted: null });

            expect(result.success).toBe(false);
        });
    });

    describe("presence + defaults", () => {
        test(".default(false) emits false on missing input (falsy defaults aren't lost)", async () => {
            const schema = v.schema({ accepted: v.boolean().default(false) });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.accepted).toBe(false);
            }
        });

        test(".optional() lets the field be absent", async () => {
            const schema = v.schema({ accepted: v.boolean().optional() });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.prototype.hasOwnProperty.call(result.data, "accepted")).toBe(false);
            }
        });

        test(".nullable() accepts explicit null", async () => {
            const schema = v.schema({ accepted: v.boolean().nullable() });

            const result = await schema.validateWithoutThrow({ accepted: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.accepted).toBe(null);
            }
        });
    });
});

describe("EnumField", () => {
    describe("allowed-values check (built into v.enum)", () => {
        test("accepts a value in the allowed set", async () => {
            const schema = v.schema({
                role: v.enum(["admin", "user", "guest"] as const).required(),
            });

            const result = await schema.validateWithoutThrow({ role: "admin" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                // Compile-time narrowing: result.data.role is 'admin' | 'user' | 'guest'.
                const role: "admin" | "user" | "guest" = result.data.role;
                expect(role).toBe("admin");
            }
        });

        test("rejects a value outside the allowed set with a list of valid values", async () => {
            const schema = v.schema({
                role: v.enum(["admin", "user", "guest"] as const).required(),
            });

            const result = await schema.validateWithoutThrow({ role: "superadmin" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().role).toBe("The role field must be one of: admin, user, guest.");
            }
        });

        test("the wrong-type case is treated as not-in-set (a number isn't any allowed string)", async () => {
            const schema = v.schema({
                role: v.enum(["admin", "user"] as const).required(),
            });

            const result = await schema.validateWithoutThrow({ role: 42 });

            expect(result.success).toBe(false);
        });
    });

    describe(".default(...) and presence", () => {
        test(".default(v) fills in a missing field with one of the allowed values", async () => {
            const schema = v.schema({
                role: v.enum(["admin", "user", "guest"] as const).default("guest"),
            });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.role).toBe("guest");
            }
        });

        test(".optional() lets the enum field be absent from the input", async () => {
            const schema = v.schema({
                role: v.enum(["admin", "user"] as const).optional(),
            });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
        });

        test(".nullable() accepts an explicit null while still rejecting out-of-set strings", async () => {
            const schema = v.schema({
                role: v.enum(["admin", "user"] as const).nullable(),
            });

            const okNull = await schema.validateWithoutThrow({ role: null });
            const failOutOfSet = await schema.validateWithoutThrow({ role: "guest" });

            expect(okNull.success).toBe(true);
            expect(failOutOfSet.success).toBe(false);
        });
    });
});
