import { describe, expect, test } from "bun:test";

import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import type { InferRequest, InferSchema } from "@voltis/modules/Validation/Types/InferSchema";
import { v } from "@voltis/modules/Validation/Helpers/v";

/*
 * Type-level pins for the two userland patterns documented in
 * `docs/validation/schemas-and-fields.md` under "Type inference":
 *
 *   1. `InferRequest<typeof MyRequest>` — the canonical way to type
 *      a service or domain function against a RequestValidation's
 *      validated payload.
 *   2. `InferSchema<typeof someShape>` — the lower-level escape
 *      hatch when typing against a raw shape that isn't wrapped in
 *      a RequestValidation.
 *
 * These ran historically as a single unreadable inline conditional
 * type in the docs. The reviewer-driven fix replaces it with the
 * two named helpers above; the assignments here pin that those
 * helpers continue to produce the documented payload shape so the
 * docs example cannot silently drift from compiling code.
 *
 * Like `InferErrors.test.ts`, the real coverage is at compile time
 * (`tsc --noEmit` fails if any assignment is wrong or any
 * `@ts-expect-error` doesn't catch a real error). The runtime test
 * bodies are trivial because they exist purely to satisfy the
 * bun-test harness.
 */

class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2),
            location: v.string().optional(),
            capacity: v.number().integer().between(1, 1000),
        });
    }
}

describe("InferRequest / InferSchema — public type-helper patterns shown in docs", () => {
    test("InferRequest<MyRequest> produces the validated payload type from a RequestValidation subclass", () => {
        // Note: `InferRequest<RequestType extends RequestValidation>`
        // constrains on the INSTANCE type. Passing the constructor
        // (`typeof CreateEventRequest`) is a common-looking mistake
        // but produces a type-constraint failure — pinned implicitly
        // by the fact that this test compiles only with the
        // instance-type form.
        type EventData = InferRequest<CreateEventRequest>;

        // Positive assignment: a value matching the inferred shape
        // is assignable to the type. If the type ever drifts (e.g.
        // `title` widens to `unknown`), the assignment fails to
        // compile and surfaces the regression at build time.
        const ok: EventData = {
            title:    "Standup",
            capacity: 10,
            // `location` is optional, so it can be omitted
        };
        void ok;

        const okWithOptional: EventData = {
            title:    "Standup",
            location: "Studio A",
            capacity: 10,
        };
        void okWithOptional;

        // Negative — a missing required field must not be
        // assignable to the inferred type.
        // @ts-expect-error - `title` is required and missing
        const missingRequired: EventData = { capacity: 10 };
        void missingRequired;

        // Negative — a wrong field type must not assign.
        // @ts-expect-error - `capacity` must be a number, not a string
        const wrongType: EventData = { title: "Standup", capacity: "10" };
        void wrongType;

        expect(true).toBe(true);
    });

    test("InferSchema<typeof shape> produces the payload type from a raw shape (no RequestValidation wrapper)", () => {
        // The lower-level escape hatch — typing a function against
        // a shape that wasn't declared inside a RequestValidation.
        // `as const` is needed so TypeScript narrows the property
        // types to the specific field-validator instances rather
        // than widening to `FieldValidator<unknown>`.
        const eventShape = {
            title:    v.string().required().min(2),
            capacity: v.number().integer().between(1, 1000),
        } as const;

        type EventData = InferSchema<typeof eventShape>;

        const ok: EventData = { title: "Standup", capacity: 10 };
        void ok;

        // @ts-expect-error - `title` is required
        const missing: EventData = { capacity: 10 };
        void missing;

        expect(true).toBe(true);
    });
});
