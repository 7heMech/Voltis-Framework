import { describe, expect, test } from "bun:test";

import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import type { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";
import { v } from "@voltis/modules/Validation/Helpers/v";

describe("RequestValidation", () => {
    describe("`prepare()` async contract", () => {
        // Regression: `validateAgainst` previously called `this.prepare(rawData)`
        // synchronously and forwarded the raw return value straight to the
        // schema. A subclass with an `async prepare()` would then have its
        // `Promise` instance type-checked as the root object, producing the
        // confusing failure "Expected an object payload." with no hint that
        // an unawaited Promise was the cause. The fix is twofold: the base
        // `prepare()` is now declared `async` (so its return type expresses
        // the async contract) and `validateAgainst` awaits the result before
        // handing it to the schema. These tests pin both the sync-override
        // path (a plain value still works) and the async-override path (the
        // resolved value reaches the schema, not the Promise).

        test("a synchronous `prepare()` override that returns a plain value still feeds the schema correctly", async () => {
            // `async` on the base method wraps a non-Promise return in
            // Promise.resolve automatically, so subclass authors who only
            // need synchronous massaging keep working without touching
            // their override beyond matching the new signature.
            class TrimEmailRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ email: ReturnType<typeof v.string> }>
                {
                    return v.schema({
                        email: v.string().required().email(),
                    });
                }

                public override async prepare(rawData: unknown): Promise<unknown>
                {
                    const data = rawData as Record<string, unknown>;
                    return {
                        ...data,
                        email: typeof data.email === "string"
                            ? data.email.trim().toLowerCase()
                            : data.email,
                    };
                }
            }

            const request = new TrimEmailRequest();
            const validated = await request.validateAgainst({ email: "  Luke@Example.com  " });

            expect(validated).toEqual({ email: "luke@example.com" });
        });

        test("an async `prepare()` override has its resolved value handed to the schema, not the Promise itself", async () => {
            // This is the core regression. Before the fix, the schema's
            // root-object type check ran against a `Promise` instance and
            // emitted "Expected an object payload." here. After the fix,
            // the awaited record reaches the schema and validation
            // succeeds.
            class JwtPreparedRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{
                    ownerId: ReturnType<typeof v.string>;
                    title:   ReturnType<typeof v.string>;
                }>
                {
                    return v.schema({
                        ownerId: v.string().required().uuid(),
                        title:   v.string().required().min(2),
                    });
                }

                public override async prepare(rawData: unknown): Promise<unknown>
                {
                    // Simulate a real async pre-processing step — decoding
                    // a JWT or hitting a lookup table. The microtask yield
                    // proves the value is genuinely awaited, not just an
                    // already-resolved Promise that happens to settle in
                    // the same tick.
                    const decodedSubject = await Promise.resolve("550e8400-e29b-41d4-a716-446655440000");
                    const data = (rawData ?? {}) as Record<string, unknown>;
                    return { ...data, ownerId: decodedSubject };
                }
            }

            const request = new JwtPreparedRequest();
            const validated = await request.validateAgainst({ title: "Standup" });

            expect(validated).toEqual({
                ownerId: "550e8400-e29b-41d4-a716-446655440000",
                title:   "Standup",
            });
        });

        test("an async `prepare()` that rejects propagates the rejection rather than feeding a Promise to the schema", async () => {
            // A throwing `prepare()` should surface its own error, not get
            // swallowed by the schema's "Expected an object payload" message.
            class FailingPrepareRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ title: ReturnType<typeof v.string> }>
                {
                    return v.schema({ title: v.string().required() });
                }

                public override async prepare(_rawData: unknown): Promise<unknown>
                {
                    throw new Error("lookup table unavailable");
                }
            }

            const request = new FailingPrepareRequest();

            await expect(request.validateAgainst({ title: "Standup" })).rejects.toThrow("lookup table unavailable");
        });

        test("the default `prepare()` is async and the unprepared body is forwarded to the schema as-is", async () => {
            // Subclasses that don't override `prepare()` still see their
            // raw payload reach the schema unchanged — the base async
            // implementation is a pass-through.
            class PlainRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ title: ReturnType<typeof v.string> }>
                {
                    return v.schema({ title: v.string().required().min(2) });
                }
            }

            const request = new PlainRequest();
            const validated = await request.validateAgainst({ title: "Standup" });

            expect(validated).toEqual({ title: "Standup" });

            // Sanity check on the base method itself — calling it directly
            // returns a Promise that resolves to the unchanged payload.
            const passedThrough = await request.prepare({ anything: 1 });
            expect(passedThrough).toEqual({ anything: 1 });
        });

        test("validation errors raised after `prepare()` still surface as `ValidationException`", async () => {
            // `prepare()` going async must not accidentally swallow the
            // schema's own failures — a prepared-but-invalid payload still
            // takes the normal ValidationException path.
            class StrictRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ email: ReturnType<typeof v.string> }>
                {
                    return v.schema({ email: v.string().required().email() });
                }

                public override async prepare(rawData: unknown): Promise<unknown>
                {
                    return rawData;
                }
            }

            const request = new StrictRequest();

            await expect(request.validateAgainst({ email: "not-an-email" })).rejects.toBeInstanceOf(ValidationException);
        });
    });
});
