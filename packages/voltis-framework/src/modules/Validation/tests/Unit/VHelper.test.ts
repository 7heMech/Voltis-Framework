import { describe, expect, expectTypeOf, test } from "bun:test";

import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { FieldReference, isFieldReference } from "#voltis/modules/Validation/Refs/FieldReference";
import { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * The `v` namespace is userland's primary entry point. Most of its
 * behaviour is exercised indirectly through schema tests; these tests
 * pin the namespace-level methods themselves so a regression in
 * `v.validate`, `v.validateWithoutThrow`, or `v.ref` is caught
 * independently.
 */
describe("v namespace", () => {
    describe("v.validate(data, shape) — throwing entry point", () => {
        test("returns the typed payload on success", async () => {
            const data = await v.validate({ name: "Luke" }, {
                name: v.string().required(),
            });

            expect(data).toEqual({ name: "Luke" });
        });

        test("throws ValidationException on failure with the flat errors map attached", async () => {
            try
            {
                await v.validate({}, { name: v.string().required() });
                throw new Error("Expected ValidationException to be thrown.");
            }
            catch (caught: unknown)
            {
                expect(caught).toBeInstanceOf(ValidationException);
                expect((caught as ValidationException).errors).toEqual({
                    name: ["The name field is required."],
                });
            }
        });

        test("accepts either a SchemaValidator instance or a raw shape object", async () => {
            const explicitSchema = v.schema({ name: v.string().required() });

            const dataA = await v.validate({ name: "Luke" }, explicitSchema);
            const dataB = await v.validate({ name: "Luke" }, { name: v.string().required() });

            expect(dataA).toEqual({ name: "Luke" });
            expect(dataB).toEqual({ name: "Luke" });
        });

        test("accepts a root `.optional()` schema and resolves undefined for an absent payload, typed honestly", async () => {
            // The helper's schema parameter carries the same presence-flag
            // generics as `SchemaValidator.validate` itself, so the ad-hoc
            // entry point and the schema method agree about one contract:
            // a root-modified schema routes through both, and the payload
            // type carries the widening.
            const payload = await v.validate(undefined, v.schema({ name: v.string().required() }).optional());

            expect(payload).toBeUndefined();
            expectTypeOf(payload).toEqualTypeOf<{ name: string } | undefined>();
        });

        test("a bare shape keeps the narrow payload type — the flag generics default to false", async () => {
            const payload = await v.validate({ name: "Luke" }, { name: v.string().required() });

            expect(payload).toEqual({ name: "Luke" });
            expectTypeOf(payload).toEqualTypeOf<{ name: string }>();
        });
    });

    describe("v.validateWithoutThrow(data, shape) — non-throwing entry point", () => {
        test("returns a success result with the typed data", async () => {
            const result = await v.validateWithoutThrow({ name: "Luke" }, {
                name: v.string().required(),
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.name).toBe("Luke");
            }
        });

        test("returns a failure result with the ErrorBag on validation failure (no throw)", async () => {
            const result = await v.validateWithoutThrow({}, {
                name: v.string().required(),
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("name")).toBe(true);
            }
        });

        test("the discriminated union narrows correctly with `if (result.success)`", async () => {
            const result = await v.validateWithoutThrow({ name: "Luke" }, {
                name: v.string().required(),
            });

            if (result.success)
            {
                // result.data is typed { name: string } here
                const name: string = result.data.name;
                expect(name).toBe("Luke");
            }
            else
            {
                // result.errors exists here
                throw new Error("Expected success");
            }
        });

        test("accepts a root `.nullable()` schema and surfaces success(null), typed honestly", async () => {
            const result = await v.validateWithoutThrow(null, v.schema({ name: v.string().required() }).nullable());

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeNull();
                expectTypeOf(result.data).toEqualTypeOf<{ name: string } | null>();
            }
        });
    });

    describe("v.ref(path) — field references", () => {
        test("returns a FieldReference instance carrying the supplied path", () => {
            const ref = v.ref("password");

            expect(ref).toBeInstanceOf(FieldReference);
            expect(ref.path).toBe("password");
        });

        test("references are detectable via the isFieldReference type guard", () => {
            const ref = v.ref("password");
            const literal = "password";

            expect(isFieldReference(ref)).toBe(true);
            expect(isFieldReference(literal)).toBe(false);
            expect(isFieldReference({ path: "password" })).toBe(false);
            expect(isFieldReference(null)).toBe(false);
            expect(isFieldReference(undefined)).toBe(false);
        });

        test("dot-notation paths are stored as-is (resolution is the rule's job)", () => {
            const ref = v.ref("address.line1");

            expect(ref.path).toBe("address.line1");
        });
    });

    describe("v.schema(shape)", () => {
        test("returns a SchemaValidator instance", () => {
            const schema = v.schema({ name: v.string().required() });

            expect(schema).toBeInstanceOf(SchemaValidator);
        });

        test("the schema's own .validateWithoutThrow() and v.validateWithoutThrow() produce the same result for the same input", async () => {
            const shape = { name: v.string().required() };
            const schema = v.schema(shape);

            const direct = await schema.validateWithoutThrow({ name: "Luke" });
            const viaNamespace = await v.validateWithoutThrow({ name: "Luke" }, shape);

            expect(direct.success).toBe(true);
            expect(viaNamespace.success).toBe(true);
            if (direct.success && viaNamespace.success)
            {
                expect(direct.data).toEqual(viaNamespace.data);
            }
        });

        test("forwards the optional custom-messages map to SchemaValidator", async () => {
            // The helper used to drop the second/third constructor
            // arguments, leaving `v.schema(shape, messages)` calls
            // silently no-ops. Now the maps thread through and userland
            // can attach schema-local overrides via the
            // `<fieldPath>.<ruleName>` convention without subclassing
            // `RequestValidation`.
            const schema = v.schema(
                {
                    name: v.string().required(),
                },
                {
                    "name.required": "Please tell us your name.",
                },
            );

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().name).toBe("Please tell us your name.");
            }
        });

        test("forwards the optional attribute-overrides map to SchemaValidator", async () => {
            // Attribute overrides substitute the `:attribute`
            // placeholder in any message — built-in or custom — so a
            // top-level helper that drops the map would silently strip
            // a userland-facing display name from every failure
            // message.
            const schema = v.schema(
                {
                    dob: v.string().required(),
                },
                {},
                {
                    dob: "date of birth",
                },
            );

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().dob).toBe("The date of birth field is required.");
            }
        });

        test("schema-local messages and attribute overrides can be supplied together", async () => {
            // Belt-and-braces: both maps used at once, proving they
            // don't interfere with one another. The custom message
            // references `:attribute` so the attribute override is
            // also exercised through the same failure.
            const schema = v.schema(
                {
                    dob: v.string().required(),
                },
                {
                    "dob.required": "We need your :attribute to verify your account.",
                },
                {
                    dob: "date of birth",
                },
            );

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().dob).toBe(
                    "We need your date of birth to verify your account."
                );
            }
        });

        test("nested schemas inherit their parent schema's local messages by field path", async () => {
            // A schema-local message attached to a nested-path key
            // (`address.line1.required`) on the OUTER schema's
            // messages map must still apply when the INNER schema's
            // field walk emits at that concrete path. This proves
            // the helper-forwarded messages flow through the same
            // schema-wide prefixing mechanism that
            // `RequestValidation.messages()` relies on.
            const schema = v.schema(
                {
                    address: v.schema({
                        line1: v.string().required(),
                    }),
                },
                {
                    "address.line1.required": "Please provide a street address.",
                },
            );

            const result = await schema.validateWithoutThrow({ address: {} });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()["address.line1"]).toBe(
                    "Please provide a street address."
                );
            }
        });
    });

    describe("field constructors return fresh independent instances", () => {
        test("two consecutive v.string() calls produce independent fields", () => {
            const a = v.string().required().min(2);
            const b = v.string().optional();

            // Asserting `a` and `b` don't share state — the easiest
            // structural check is that they're not the same reference.
            expect(a).not.toBe(b);
        });

        test("v.array() with a FieldValidator argument uses it as the item validator", async () => {
            const schema = v.schema({
                tags: v.array(v.string().required()).min(1),
            });

            const result = await schema.validateWithoutThrow({ tags: ["one", "two"] });

            expect(result.success).toBe(true);
        });

        test("v.array() with a plain shape object auto-wraps in v.schema (the shorthand)", async () => {
            const schema = v.schema({
                items: v.array({
                    name: v.string().required(),
                }).min(1),
            });

            const result = await schema.validateWithoutThrow({
                items: [{ name: "first" }, { name: "second" }],
            });

            expect(result.success).toBe(true);
        });
    });
});
