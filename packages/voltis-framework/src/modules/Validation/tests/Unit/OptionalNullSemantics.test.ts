import { describe, expect, expectTypeOf, test } from "bun:test";

import { v } from "@voltis/modules/Validation/Helpers/v";
import { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";

/**
 * Pins the contract that `.optional()` and `.nullable()` are
 * orthogonal — `.optional()` controls whether the KEY may be absent
 * from the input, `.nullable()` controls whether `null` is an
 * accepted VALUE. The two never substitute for each other.
 *
 * Regression: an earlier implementation conflated null with absent
 * on `.optional()` (not `.nullable()`) fields and silently dropped
 * the value from the validated payload. That was a real footgun for
 * PATCH-style APIs where `null` typically means "clear this value"
 * — clients sending `{ field: null }` would get back `{}` and never
 * know their intent had been thrown away.
 *
 * The matrix this file exhausts (mirrors the docs):
 *
 *   Modifier            | `null` input           | `undefined` input
 *   -----------------------------------------------------------------
 *   `.required()`       | validation error       | validation error
 *   `.nullable()`       | preserved as `null`    | validation error
 *   `.optional()`       | validation error       | key omitted from output
 *   `.optional().nullable()` | preserved as `null` | key omitted from output
 *
 * A `null` on a field that must be sent (`.required()`, the default)
 * is still a null rejection, but it is worded as the field being
 * required, since that is what an empty form field means to the person
 * filling it in; a field that may be left out is told `null` is not
 * accepted. The wording cases are at the end of this file.
 *
 * The top-level "null body equals no body" conflation
 * (`v.schema().optional()` accepting `null` as `undefined`) is a
 * deliberate request-boundary special case implemented in
 * `SchemaValidator.runWithMessages` — pinned separately so the
 * boundary and the per-field semantics can never drift apart.
 */
describe("`.optional()` and `.nullable()` are orthogonal — null semantics", () => {
    describe("nested field receives explicit null", () => {
        test(".required() rejects null, worded as the field being required", async () => {
            const schema = v.schema({ note: v.string().required() });
            const result = await schema.validateWithoutThrow({ note: null });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().note).toBe("The note field is required.");
            }
        });

        test(".nullable() (no .optional()) accepts null and writes it to the output", async () => {
            const schema = v.schema({ note: v.string().nullable() });
            const result = await schema.validateWithoutThrow({ note: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.note).toBe(null);

                // Type-level pin (checked by `bun run typecheck`, a no-op at
                // runtime): a schema with no top-level modifiers keeps a narrow
                // data type — no `| null` / `| undefined` leaks in from the
                // schema-level widening that `.nullable()` / `.optional()` add.
                expectTypeOf(result.data).toEqualTypeOf<{ note: string | null }>();
            }
        });

        test(".optional() (no .nullable()) REJECTS null — does NOT silently treat it as absent", async () => {
            // Regression: pre-fix, this returned
            // `{ success: true, data: {} }` — the explicit `null`
            // was silently dropped from the validated payload, which
            // broke any caller using `null` to mean "clear this
            // value" (PATCH semantics, optional-but-explicit
            // intents). Post-fix, the contract documented in
            // `schemas-and-fields.md` is enforced: `null` requires
            // `.nullable()` regardless of `.optional()`.
            const schema = v.schema({ note: v.string().optional() });
            const result = await schema.validateWithoutThrow({ note: null });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().note).toBe("This note must not be null.");
            }
        });

        test(".optional().nullable() accepts null and writes it to the output", async () => {
            const schema = v.schema({ note: v.string().optional().nullable() });
            const result = await schema.validateWithoutThrow({ note: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.note).toBe(null);
            }
        });
    });

    describe("nested field receives undefined / missing key", () => {
        test(".required() rejects with the required error", async () => {
            const schema = v.schema({ note: v.string().required() });
            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().note).toBe("The note field is required.");
            }
        });

        test(".nullable() (no .optional()) rejects with the required error — absence is still absence", async () => {
            // `.nullable()` only loosens the value side; the key is
            // still required to be present (the `.required()` default).
            const schema = v.schema({ note: v.string().nullable() });
            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().note).toBe("The note field is required.");
            }
        });

        test(".optional() omits the key from the output", async () => {
            const schema = v.schema({ note: v.string().optional() });
            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.prototype.hasOwnProperty.call(result.data, "note")).toBe(false);
            }
        });

        test(".optional().nullable() omits the key from the output", async () => {
            const schema = v.schema({ note: v.string().optional().nullable() });
            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.prototype.hasOwnProperty.call(result.data, "note")).toBe(false);
            }
        });
    });

    describe("nested schema-as-field receives explicit null", () => {
        // Same matrix applied to `v.schema({...}).optional()` used
        // inside a parent schema. The earlier null→absent conflation
        // lived in `SchemaValidator.executeValidation` too, so a
        // nested optional schema silently dropped explicit nulls.

        test(".optional() nested schema REJECTS null", async () => {
            const schema = v.schema({
                name:    v.string().required(),
                profile: v.schema({ bio: v.string().required() }).optional(),
            });

            const result = await schema.validateWithoutThrow({ name: "Luke", profile: null });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().profile).toBe("This profile must not be null.");
            }
        });

        test(".optional().nullable() nested schema accepts null and writes it to the output", async () => {
            const schema = v.schema({
                name:    v.string().required(),
                profile: v.schema({ bio: v.string().required() }).optional().nullable(),
            });

            const result = await schema.validateWithoutThrow({ name: "Luke", profile: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.profile).toBe(null);
            }
        });
    });

    describe("array item validators receive explicit null", () => {
        // The inner-item presence matrix documented in
        // `schemas-and-fields.md`:
        //
        //   `.optional()` item + null input → validation error at indexed path
        //   `.optional().nullable()` item + null input → preserved
        //
        // Pre-fix the `.optional()` row produced a silent
        // `undefined` slot in the output array — the explicit `null`
        // input position was dropped and replaced with the absent
        // sentinel. Now it emits an indexed validation error.

        test(".optional() inner item rejects null at the indexed path", async () => {
            const schema = v.schema({
                tags: v.array(v.string().optional()),
            });

            const result = await schema.validateWithoutThrow({ tags: ["ok", null, "also-ok"] });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags.1")).toBe(true);
                // The default `:attribute` placeholder is the
                // humanised field path (`tags.1` → `tags 1`), so the
                // emitted message reads naturally for the caller.
                expect(result.errors.first()["tags.1"]).toBe("This tags 1 must not be null.");
            }
        });

        test(".optional().nullable() inner item preserves null in the validated output array", async () => {
            const schema = v.schema({
                tags: v.array(v.string().optional().nullable()),
            });

            const result = await schema.validateWithoutThrow({ tags: ["ok", null, "also-ok"] });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.tags).toEqual(["ok", null, "also-ok"]);
            }
        });
    });

    describe("top-level schema receives null (request-boundary special case)", () => {
        // The one place the conflation IS intended: an
        // `v.schema().optional()` at the request boundary treats a
        // null body the same as a missing body. Implemented in
        // `runWithMessages` so it never leaks down to nested fields.
        // These tests pin the documented top-level contract end-to-
        // end against the public entry point.

        test("v.schema().optional() with null input returns success(undefined)", async () => {
            const schema = v.schema({ title: v.string().required() }).optional();
            const result = await schema.validateWithoutThrow(null);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeUndefined();
            }
        });

        test("v.schema().optional() with undefined input returns success(undefined)", async () => {
            const schema = v.schema({ title: v.string().required() }).optional();
            const result = await schema.validateWithoutThrow(undefined);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeUndefined();

                // Type-level pin (checked by `bun run typecheck`, a no-op at
                // runtime): the schema-level `.optional()` flag threads into
                // the result — `data` honestly carries `| undefined`.
                expectTypeOf(result.data).toEqualTypeOf<{ title: string } | undefined>();
            }
        });

        test("v.schema().nullable() with null input returns success(null) — null is a real value", async () => {
            // `.nullable()` is the modifier that says "null is a
            // valid value for this schema." The top-level conflation
            // is OFF when nullable is set, so the standard pipeline
            // surfaces `success(null)` rather than `success(undefined)`.
            const schema = v.schema({ title: v.string().required() }).nullable();
            const result = await schema.validateWithoutThrow(null);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeNull();

                // Type-level pin (checked by `bun run typecheck`, a no-op at
                // runtime): the schema-level `.nullable()` flag threads into
                // the result — `data` honestly carries `| null`.
                expectTypeOf(result.data).toEqualTypeOf<{ title: string } | null>();
            }
        });

        test("v.schema().optional().nullable() with undefined input returns success(undefined)", async () => {
            // The combined shape is the only one whose payload type carries
            // BOTH extra union members — pin the full union so neither flag's
            // contribution can silently drop out of the threading.
            const schema = v.schema({ title: v.string().required() }).optional().nullable();
            const result = await schema.validateWithoutThrow(undefined);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeUndefined();
                expectTypeOf(result.data).toEqualTypeOf<{ title: string } | null | undefined>();
            }
        });

        test("v.schema().optional().nullable() with null input returns success(null) — nullable outranks the conflation", async () => {
            // The top-level null→undefined conflation is gated on
            // "optional AND NOT nullable". With both flags set, null is a
            // legitimate value in its own right, so it must survive as
            // `success(null)` — never be silently downgraded to
            // `success(undefined)`.
            const schema = v.schema({ title: v.string().required() }).optional().nullable();
            const result = await schema.validateWithoutThrow(null);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeNull();
                expectTypeOf(result.data).toEqualTypeOf<{ title: string } | null | undefined>();
            }
        });

        test("v.schema() (required, default) with null input fails — pre-existing contract", async () => {
            // The default-required top-level schema treats null as
            // an invalid payload. Pinned alongside the optional and
            // nullable cases so the three behaviours are documented
            // together.
            const schema = v.schema({ title: v.string().required() });
            const result = await schema.validateWithoutThrow(null);

            expect(result.success).toBe(false);
        });
    });

    describe("how a null rejection is worded", () => {
        // A form sends a field left empty as an empty string, which the
        // template's ConvertEmptyStringsToNull transform turns into
        // null. So for a field that must be sent, a null is worded as
        // the field being required, and an app writes one message for
        // both cases. A field that may be left out keeps "must not be
        // null": there the caller chose to send a value it refuses.

        test("a field that must be sent takes the app's required message for a null", async () => {
            const schema = new SchemaValidator(
                { title: v.string().required() },
                { "title.required": "Please give a title." }
            );

            const missing = await schema.validateWithoutThrow({});
            const empty = await schema.validateWithoutThrow({ title: null });

            expect(missing.success || missing.errors.first().title).toBe("Please give a title.");
            expect(empty.success || empty.errors.first().title).toBe("Please give a title.");
        });

        test("the app's null message wins over its required message, so a null can still be worded apart", async () => {
            const schema = new SchemaValidator(
                { title: v.string().required() },
                { "title.required": "Please give a title.", "title.null": "The title cannot be cleared." }
            );

            const result = await schema.validateWithoutThrow({ title: null });

            expect(result.success || result.errors.first().title).toBe("The title cannot be cleared.");
        });

        test("a wildcard required message reaches a null array item that must be sent", async () => {
            const schema = new SchemaValidator(
                { tags: v.array(v.string().required()) },
                { "tags.*.required": "Each tag needs a name." }
            );

            const result = await schema.validateWithoutThrow({ tags: ["a", null] });

            expect(result.success || result.errors.first()["tags.1"]).toBe("Each tag needs a name.");
        });

        test("a field with a default may be left out, so a null keeps the null wording, never the required message", async () => {
            const schema = new SchemaValidator(
                { status: v.string().default("draft") },
                { "status.required": "Please choose a status." }
            );

            const result = await schema.validateWithoutThrow({ status: null });

            expect(result.success || result.errors.first().status).toBe("This status must not be null.");
        });

        test("an optional field keeps the null wording, never the required message", async () => {
            const schema = new SchemaValidator(
                { note: v.string().optional() },
                { "note.required": "Please write a note." }
            );

            const result = await schema.validateWithoutThrow({ note: null });

            expect(result.success || result.errors.first().note).toBe("This note must not be null.");
        });

        test("a nested schema that must be sent is worded as required too", async () => {
            const schema = v.schema({ profile: v.schema({ bio: v.string().required() }) });

            const result = await schema.validateWithoutThrow({ profile: null });

            expect(result.success || result.errors.first().profile).toBe("The profile field is required.");
        });

        test("a required top-level schema given null gets the missing-payload message, as an absent payload does", async () => {
            const schema = v.schema({ title: v.string().required() });

            const nullBody = await schema.validateWithoutThrow(null);
            const noBody = await schema.validateWithoutThrow(undefined);

            expect(nullBody.success || nullBody.errors.first()[""]).toBe("Expected an object payload.");
            expect(noBody.success || noBody.errors.first()[""]).toBe("Expected an object payload.");
        });
    });
});
