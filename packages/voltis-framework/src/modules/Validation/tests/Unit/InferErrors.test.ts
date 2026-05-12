import { describe, expect, test } from "bun:test";

import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import type {
    InferErrors,
    InferRequestErrors,
    SchemaErrorPath,
} from "@voltis/modules/Validation/Types/InferErrors";
import { v } from "@voltis/modules/Validation/Helpers/v";

/*
 * The tests in this file are type-level — they assert via assignment
 * (positive) and `@ts-expect-error` (negative) that `InferErrors`
 * walks a schema shape into the expected path union. They run as
 * trivial no-op test bodies under `bun test`; the real coverage
 * happens at compile time via `tsc --noEmit`, which fails the build
 * if any assignment is wrong or any `@ts-expect-error` doesn't catch
 * an actual error.
 *
 * Pattern recap:
 *
 *   const ok: Errors = { knownPath: ['err'] };
 *   void ok;
 *
 *   // @ts-expect-error - 'unknown' is not in the schema path union
 *   const bad: Errors = { unknown: ['err'] };
 *   void bad;
 *
 * If `knownPath` is wrongly missing from the union, the assignment
 * errors. If `unknown` is wrongly IN the union, the `@ts-expect-error`
 * fires because the next line has no error. Both directions enforced.
 */

describe("InferErrors — type-level inference of validation error paths", () => {
    test("a flat schema produces a Record keyed by each top-level field plus the schema-root key", () => {
        const schema = v.schema({
            title: v.string().required().min(2),
            age:   v.number().optional(),
        });

        type Errors = InferErrors<typeof schema["shape"]>;

        const ok: Errors = {
            title: ["The title field is required."],
            age:   ["Must be an integer."],
            "":    ["A schema-root refinement failed."],
        };

        // @ts-expect-error - 'unknown' is not a path in this schema
        const notInSchema: Errors = { unknown: ["err"] };
        void notInSchema;

        expect(Object.keys(ok).sort()).toEqual(["", "age", "title"]);
        expect(ok.title?.[0]).toBe("The title field is required.");
        expect(ok[""]?.[0]).toBe("A schema-root refinement failed.");
    });

    test("a nested schema contributes the parent path AND every inner field path", () => {
        // The parent path (`"address"`) covers type-failure errors on
        // the inner object as a whole (e.g. "must be an object").
        // Inner paths (`"address.line1"` etc.) cover per-field errors.
        const schema = v.schema({
            address: v.schema({
                line1:    v.string().required(),
                postcode: v.string().required().min(5),
            }),
        });

        type Errors = InferErrors<typeof schema["shape"]>;

        const ok: Errors = {
            address:            ["The address field must be an object."],
            "address.line1":    ["Line 1 is required."],
            "address.postcode": ["Must be at least 5 characters."],
            "":                 ["Root refinement."],
        };

        // @ts-expect-error - 'address.unknown' is not in the inner shape
        const innerUnknown: Errors = { "address.unknown": ["err"] };
        void innerUnknown;

        expect(Object.keys(ok)).toContain("address");
        expect(Object.keys(ok)).toContain("address.line1");
        expect(Object.keys(ok)).toContain("address.postcode");
        expect(ok["address.postcode"]).toEqual(["Must be at least 5 characters."]);
    });

    test("an array of primitives contributes both the array's own path and `${name}.${number}` per-item paths", () => {
        // The array path (`"tags"`) covers array-level rules — `.min`,
        // `.max`, `.unique`, etc. Per-item paths (`tags.0`, `tags.1`,
        // ...) cover the inner string's own rules — `.min`, `.email`,
        // etc.
        const schema = v.schema({
            tags: v.array(v.string().required().min(2)),
        });

        type Errors = InferErrors<typeof schema["shape"]>;

        const ok: Errors = {
            tags:     ["Must have at least 1 item."],
            "tags.0": ["Must be at least 2 characters."],
            "tags.7": ["Must be at least 2 characters."],
        };

        // @ts-expect-error - 'tags.foo' is not a numeric index
        const nonNumericIndex: Errors = { "tags.foo": ["err"] };
        void nonNumericIndex;

        const indexedKeys = Object.keys(ok).filter(key => key.startsWith("tags."));
        expect(indexedKeys.sort()).toEqual(["tags.0", "tags.7"]);
        expect(ok.tags?.[0]).toBe("Must have at least 1 item.");
    });

    test("an array of objects contributes the array path, the item-schema path, and every inner field path", () => {
        // For an `ArrayField<SchemaValidator<Inner>>`, the type produces:
        //  - `attendees`         — array-level rules.
        //  - `attendees.${number}` — per-item type-failure or refinements.
        //  - `attendees.${number}.name` / `.email` — per-inner-field.
        const schema = v.schema({
            attendees: v.array(v.schema({
                name:  v.string().required(),
                email: v.string().required().email(),
            })),
        });

        type Errors = InferErrors<typeof schema["shape"]>;

        const ok: Errors = {
            attendees:           ["Items must be unique."],
            "attendees.3":       ["The attendee must be an object."],
            "attendees.0.name":  ["The name field is required."],
            "attendees.7.email": ["Must be a valid email address."],
        };

        // @ts-expect-error - 'attendees.0.phone' is not in the inner shape
        const innerUnknown: Errors = { "attendees.0.phone": ["err"] };
        void innerUnknown;

        expect(ok.attendees).toEqual(["Items must be unique."]);
        expect(ok["attendees.0.name"]).toEqual(["The name field is required."]);
        expect(ok["attendees.7.email"]?.[0]).toContain("email address");
    });

    test("deeply nested schemas (3+ levels) keep walking", () => {
        // `events.${number}.attendees.${number}.email` — pin the
        // recursion depth handles non-trivial nesting without bumping
        // up against TS's recursion limit on realistic schemas.
        const schema = v.schema({
            events: v.array(v.schema({
                title:     v.string().required(),
                attendees: v.array(v.schema({
                    name:  v.string().required(),
                    email: v.string().required().email(),
                })),
            })),
        });

        type Errors = InferErrors<typeof schema["shape"]>;

        const ok: Errors = {
            "events":                          ["Array-level error."],
            "events.0":                        ["Item-level error."],
            "events.0.title":                  ["Title error."],
            "events.0.attendees":              ["Nested array-level error."],
            "events.0.attendees.5.name":       ["Deeply-nested per-field error."],
            "events.2.attendees.7.email":      ["Different indices, same shape."],
            "":                                ["Root refinement."],
        };

        expect(Object.keys(ok)).toHaveLength(7);
        expect(ok["events.0.attendees.5.name"]).toEqual(["Deeply-nested per-field error."]);
        expect(ok["events.2.attendees.7.email"]).toEqual(["Different indices, same shape."]);
    });

    test("the schema-root `\"\"` key is always present in the typed envelope", () => {
        // Even for schemas with no fields at all (uncommon but legal),
        // the `""` slot for `.refine(...)` failures must remain in the
        // union — refinements can be added to any schema regardless of
        // its shape.
        const schema = v.schema({});

        type Errors = InferErrors<typeof schema["shape"]>;

        const ok: Errors = {
            "": ["A whole-shape refinement failed."],
        };

        expect(Object.keys(ok)).toEqual([""]);
        expect(ok[""]).toEqual(["A whole-shape refinement failed."]);
    });

    test("`SchemaErrorPath<Shape>` exposes the path union as a standalone type for narrowing helpers", () => {
        const schema = v.schema({
            title: v.string().required(),
            tags:  v.array(v.string().required()),
        });

        type Paths = SchemaErrorPath<typeof schema["shape"]>;

        // The array's element type is `Paths` — so this both pins (at
        // compile time) that each member is a valid path AND gives
        // the test a runtime assertion the reader can see.
        const knownPaths: Paths[] = ["title", "tags", "tags.0", ""];

        // @ts-expect-error - 'unknown' is not in the union
        const bad: Paths = "unknown";
        void bad;

        expect(knownPaths).toEqual(["title", "tags", "tags.0", ""]);
        expect(knownPaths).toContain("title");
        expect(knownPaths).toContain("");
    });

    test("`InferRequestErrors<RequestType>` extracts the error envelope from a RequestValidation subclass", () => {
        // Parallel to how `InferRequest<RequestType>` extracts the
        // validated payload. Single source of truth: the request class
        // — client and server share the same type.
        class CreateEventRequest extends RequestValidation
        {
            // Note: no explicit return type — `InferRequest` /
            // `InferRequestErrors` rely on the narrow inferred return
            // type from the schema body. Adding an explicit
            // `SchemaValidator<any>` annotation here would widen the
            // type and break the inference, exactly as the
            // form-requests docs warn.
            public override schema()
            {
                return v.schema({
                    title: v.string().required(),
                    attendees: v.array({
                        name:  v.string().required(),
                        email: v.string().required().email(),
                    }),
                });
            }
        }

        type Errors = InferRequestErrors<CreateEventRequest>;

        const ok: Errors = {
            title:               ["The title field is required."],
            attendees:           ["Items must be unique."],
            "attendees.0.email": ["Must be a valid email address."],
            "":                  ["Root refinement."],
        };

        // @ts-expect-error - 'phone' isn't on the schema
        const bad: Errors = { phone: ["err"] };
        void bad;

        expect(Object.keys(ok).sort()).toEqual(["", "attendees", "attendees.0.email", "title"]);
        expect(ok.title).toEqual(["The title field is required."]);
        expect(ok["attendees.0.email"]?.[0]).toContain("email address");
    });

    test("the runtime `ErrorBag.all()` result is assignable to InferErrors via an `as` cast", async () => {
        // The intended userland integration pattern until the
        // typed-error-pipeline ticket lands a deeper ErrorBag rework.
        // We pin that the cast is sound — i.e. that the runtime bag's
        // shape (Record<string, string[]>) is compatible with the
        // narrower typed envelope at the type level.
        const schema = v.schema({
            title: v.string().required().min(2),
        });

        const result = await schema.validateWithoutThrow({ title: "x" });

        expect(result.success).toBe(false);
        if (!result.success)
        {
            type Errors = InferErrors<typeof schema["shape"]>;
            const typed = result.errors.all() as Errors;

            expect(typed.title).toBeDefined();
            // Runtime sanity check on the typed access:
            expect(typed.title?.[0]).toBe("Must be at least 2 characters.");
        }
    });
});
