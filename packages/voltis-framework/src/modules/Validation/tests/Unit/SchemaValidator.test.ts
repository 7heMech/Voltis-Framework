import { describe, expect, test } from "bun:test";

import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import { v } from "@voltis/modules/Validation/Helpers/v";

describe("SchemaValidator (string-only, Phase 1)", () => {
    describe("happy paths", () => {
        test("a schema with required and optional string fields validates a complete payload", () => {
            // Demonstrates the canonical Phase 1 surface — required + optional
            // chain + .min/.max — and proves the validated output mirrors the
            // input for fields with no transformation.
            const schema = v.schema({
                title:    v.string().required().min(2).max(255),
                location: v.string().optional().max(255),
            });

            const result = schema.validateSafe({
                title: "Team standup",
                location: "Studio A",
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({
                    title: "Team standup",
                    location: "Studio A",
                });
            }
        });

        test("an absent optional field is omitted from the validated output (key, not value)", () => {
            const schema = v.schema({
                title:    v.string().required(),
                location: v.string().optional(),
            });

            const result = schema.validateSafe({ title: "Standup" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({ title: "Standup" });
                expect(Object.prototype.hasOwnProperty.call(result.data, "location")).toBe(false);
            }
        });

        test("a missing field with a `.default()` is filled in and emitted", () => {
            const schema = v.schema({
                title:  v.string().required(),
                status: v.string().default("draft"),
            });

            const result = schema.validateSafe({ title: "Standup" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({ title: "Standup", status: "draft" });
            }
        });

        test("a `.nullable()` field accepts an explicit null and writes it to the output", () => {
            const schema = v.schema({
                title: v.string().required(),
                note:  v.string().nullable(),
            });

            const result = schema.validateSafe({ title: "Standup", note: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({ title: "Standup", note: null });
            }
        });
    });

    describe("error paths", () => {
        test("a missing required field produces a 'This field is required.' error", () => {
            const schema = v.schema({
                title: v.string().required(),
            });

            const result = schema.validateSafe({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.all()).toEqual({
                    title: ["This field is required."],
                });
            }
        });

        test("a value that fails `.min(n)` reports the minimum-length default message", () => {
            const schema = v.schema({
                title: v.string().required().min(5),
            });

            const result = schema.validateSafe({ title: "hi" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()).toEqual({
                    title: "Must be at least 5 characters.",
                });
            }
        });

        test("a value with the wrong runtime type short-circuits at the type check", () => {
            // Type errors stop the rule pipeline — `.min(5)` never runs because
            // the value is not a string in the first place.
            const schema = v.schema({
                title: v.string().required().min(5),
            });

            const result = schema.validateSafe({ title: 42 });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.all()).toEqual({
                    title: ["Must be a string."],
                });
            }
        });

        test("a non-object payload is rejected with an empty-key error", () => {
            const schema = v.schema({
                title: v.string().required(),
            });

            const result = schema.validateSafe("not an object");

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("")).toBe(true);
            }
        });
    });

    describe("`v.validate(...)` throwing entry point", () => {
        test("on success, returns the validated payload directly", () => {
            const data = v.validate({ title: "Standup" }, {
                title: v.string().required(),
            });

            expect(data).toEqual({ title: "Standup" });
        });

        test("on failure, throws `ValidationException` carrying the per-field errors", () => {
            // The exception this throws is the same one the framework's
            // DefaultExceptionHandler renders as a 422 — proving the boundary
            // contract holds end to end.
            try
            {
                v.validate({}, { title: v.string().required() });
                throw new Error("Expected ValidationException to be thrown.");
            }
            catch (caught: unknown)
            {
                expect(caught).toBeInstanceOf(ValidationException);
                expect((caught as ValidationException).errors).toEqual({
                    title: ["This field is required."],
                });
            }
        });
    });

    describe("custom messages via `messages()` on RequestValidation", () => {
        test("a `<field>.<rule>` override replaces the default English message for that rule", () => {
            const schema = v.schema({
                title: v.string().required().min(5),
            });

            const result = schema.runWithMessages(
                { title: "hi" },
                { "title.min": "Title is too short — try something more descriptive." }
            );

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()).toEqual({
                    title: "Title is too short — try something more descriptive.",
                });
            }
        });
    });
});
