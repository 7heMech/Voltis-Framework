import { describe, expect, expectTypeOf, test } from "bun:test";

import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import type { ArrayField } from "@voltis/modules/Validation/Fields/ArrayField";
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

    describe("`messages()` override hook — custom error messages", () => {
        // The unit-level pin for the wiring from `validateAgainst()` to
        // the user-overridable `messages()` hook. The integration test
        // in `HttpControllerValidation.test.ts` exercises the same
        // wiring through the HTTP layer; this describe block isolates
        // the contract so a regression in `runWithMessages` plumbing
        // (or in how `validateAgainst` reads the hook) is caught
        // without grepping integration failures.

        test("a `<field>.<rule>` key replaces the default English message", async () => {
            class CustomRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ email: ReturnType<typeof v.string> }>
                {
                    return v.schema({ email: v.string().required().email() });
                }

                public override messages(): Record<string, string>
                {
                    return { "email.email": "Please enter a valid email address." };
                }
            }

            const errors = await captureValidationErrors(
                new CustomRequest(),
                { email: "not-an-email" }
            );

            expect(errors.email?.[0]).toBe("Please enter a valid email address.");
        });

        test("`:attribute` placeholder inside a custom message is substituted with the attribute name", async () => {
            // The custom message is free to reuse the framework's
            // standard placeholder set. Pin that the substitution
            // pipeline runs over the override, not just over the
            // default messages.
            class CustomRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ email: ReturnType<typeof v.string> }>
                {
                    return v.schema({ email: v.string().required().email() });
                }

                public override messages(): Record<string, string>
                {
                    return { "email.required": "We need a value for :attribute." };
                }
            }

            const errors = await captureValidationErrors(new CustomRequest(), {});

            expect(errors.email?.[0]).toBe("We need a value for email.");
        });

        test("rule-specific placeholders (e.g. `:min`) inside a custom message are substituted", async () => {
            // Rule placeholders (`:min`, `:max`, `:reference`, etc.)
            // come from the rule's own `placeholders()` method. The
            // custom message must thread through the same formatter
            // so userland can lean on the same tokens the default
            // messages use.
            class CustomRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ name: ReturnType<typeof v.string> }>
                {
                    return v.schema({ name: v.string().required().min(5) });
                }

                public override messages(): Record<string, string>
                {
                    return { "name.min": "Name needs at least :min characters." };
                }
            }

            const errors = await captureValidationErrors(new CustomRequest(), { name: "Lu" });

            expect(errors.name?.[0]).toBe("Name needs at least 5 characters.");
        });

        test("a wildcard key (`tags.*.rule`) matches a concrete indexed path", async () => {
            // The integration test exercises this through a fully-
            // assembled controller request — pin it here at the
            // unit level so the wildcard matcher's contract is
            // covered by a tight, fast test.
            class CustomRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{
                    tags: ArrayField<ReturnType<typeof v.string>>;
                }>
                {
                    return v.schema({
                        tags: v.array(v.string().required().min(2)),
                    });
                }

                public override messages(): Record<string, string>
                {
                    return { "tags.*.min": "Each tag must be at least :min characters long." };
                }
            }

            // tags.0 is "ok" (passes), tags.1 is "x" (fails .min(2))
            const errors = await captureValidationErrors(
                new CustomRequest(),
                { tags: ["ok", "x"] }
            );

            expect(errors["tags.1"]?.[0]).toBe("Each tag must be at least 2 characters long.");
        });

        test("a `<field>.<rule>` key absent from the override map falls through to the default English message", async () => {
            // Partial overrides are the common case — a subclass
            // typically only customises one or two messages. Every
            // other rule on every other field must continue to use
            // the default English message rather than producing an
            // empty string or undefined.
            class PartialRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{
                    email: ReturnType<typeof v.string>;
                    name:  ReturnType<typeof v.string>;
                }>
                {
                    return v.schema({
                        email: v.string().required().email(),
                        name:  v.string().required().min(2),
                    });
                }

                public override messages(): Record<string, string>
                {
                    return { "email.email": "Custom email message." };
                }
            }

            const errors = await captureValidationErrors(
                new PartialRequest(),
                { email: "not-an-email" }
            );

            // email.email IS overridden:
            expect(errors.email?.[0]).toBe("Custom email message.");
            // name.required is NOT overridden — falls through to the default:
            expect(errors.name?.[0]).toBe("The name field is required.");
        });

        test("the base `messages()` returns an empty record (so no-override subclasses see all defaults)", () => {
            class PlainRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ title: ReturnType<typeof v.string> }>
                {
                    return v.schema({ title: v.string().required() });
                }
            }

            expect(new PlainRequest().messages()).toEqual({});
        });
    });

    describe("`attributes()` override hook — display labels for `:attribute`", () => {
        // The unit-level pin for the wiring from `validateAgainst()`
        // to the user-overridable `attributes()` hook. Default messages
        // contain `:attribute`, which resolves to a humanised version
        // of the field path unless the subclass explicitly maps it.

        test("a mapped path replaces the auto-humanised name in default messages", async () => {
            class CustomRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ startsAt: ReturnType<typeof v.string> }>
                {
                    return v.schema({ startsAt: v.string().required() });
                }

                public override attributes(): Record<string, string>
                {
                    return { startsAt: "start date" };
                }
            }

            const errors = await captureValidationErrors(new CustomRequest(), {});

            // "The start date field is required." — NOT "The starts at
            // field is required." (auto-humanised) and NOT "The startsAt
            // field is required." (raw path).
            expect(errors.startsAt?.[0]).toBe("The start date field is required.");
        });

        test("an unmapped camelCase path auto-humanises (the behaviour `attributes()` overrides)", async () => {
            // Pin the default behaviour so the previous test's
            // override is meaningful — without this, we couldn't
            // distinguish "attributes() applied" from "the default
            // happened to produce the same output".
            class PlainRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ accountType: ReturnType<typeof v.string> }>
                {
                    return v.schema({ accountType: v.string().required() });
                }
            }

            const errors = await captureValidationErrors(new PlainRequest(), {});

            // The auto-humanised form should not contain the raw
            // camelCase identifier, and must lowercase / space-split
            // the words. Pin the exact form so a regression in the
            // humaniser is caught.
            expect(errors.accountType?.[0]).toBe("The account type field is required.");
        });

        test("`attributes()` and `messages()` compose — a custom message with `:attribute` uses the mapped label", async () => {
            // The two hooks are orthogonal but combine cleanly:
            // a userland-overridden message that references
            // `:attribute` should resolve through the userland
            // `attributes()` map before substitution, so the
            // composed output reads naturally.
            class CombinedRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ startsAt: ReturnType<typeof v.string> }>
                {
                    return v.schema({ startsAt: v.string().required() });
                }

                public override messages(): Record<string, string>
                {
                    return { "startsAt.required": "We need a :attribute to schedule the event." };
                }

                public override attributes(): Record<string, string>
                {
                    return { startsAt: "start date" };
                }
            }

            const errors = await captureValidationErrors(new CombinedRequest(), {});

            expect(errors.startsAt?.[0]).toBe("We need a start date to schedule the event.");
        });

        test("a nested-path mapping is honoured for the leaf field", async () => {
            class NestedRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{
                    user: SchemaValidator<{ email: ReturnType<typeof v.string> }>;
                }>
                {
                    return v.schema({
                        user: v.schema({
                            email: v.string().required().email(),
                        }),
                    });
                }

                public override attributes(): Record<string, string>
                {
                    return { "user.email": "user email address" };
                }
            }

            const errors = await captureValidationErrors(
                new NestedRequest(),
                { user: { email: "not-an-email" } }
            );

            expect(errors["user.email"]?.[0]).toBe("Must be a valid email address.");
            // `:attribute` would render as "user email address" if a
            // custom message used it; the default `.email()` message
            // doesn't reference `:attribute`, so we additionally
            // assert via a custom-message variant below.
        });

        test("nested-path attribute composes with a custom message that references `:attribute`", async () => {
            class NestedRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{
                    user: SchemaValidator<{ email: ReturnType<typeof v.string> }>;
                }>
                {
                    return v.schema({
                        user: v.schema({
                            email: v.string().required().email(),
                        }),
                    });
                }

                public override messages(): Record<string, string>
                {
                    return { "user.email.required": "Please provide a :attribute." };
                }

                public override attributes(): Record<string, string>
                {
                    return { "user.email": "user email address" };
                }
            }

            const errors = await captureValidationErrors(
                new NestedRequest(),
                { user: {} }
            );

            expect(errors["user.email"]?.[0]).toBe("Please provide a user email address.");
        });

        test("the base `attributes()` returns an empty record (so no-override subclasses see auto-humanised paths)", () => {
            class PlainRequest extends RequestValidation
            {
                public override schema(): SchemaValidator<{ title: ReturnType<typeof v.string> }>
                {
                    return v.schema({ title: v.string().required() });
                }
            }

            expect(new PlainRequest().attributes()).toEqual({});
        });
    });

    describe("`resolveSchema()` — one schema build per request instance", () => {
        // Regression: the HTTP form path resolves the schema to guide its
        // coercion walk and `validateAgainst` resolves it again to validate.
        // The per-instance memo makes those the SAME SchemaValidator tree —
        // one build per `request.validate()` call, and coercion can never be
        // guided by a different shape than the one that validates.

        class CountingSchemaRequest extends RequestValidation
        {
            private static buildCount: number = 0;

            // Consume-style read: returns the recorded count and clears it,
            // so each test starts clean regardless of ordering.
            public static consumeBuildCount(): number
            {
                const count = CountingSchemaRequest.buildCount;
                CountingSchemaRequest.buildCount = 0;
                return count;
            }

            public override schema()
            {
                CountingSchemaRequest.buildCount += 1;
                return v.schema({ title: v.string().required() });
            }
        }

        test("resolveSchema() returns the same SchemaValidator instance on every call and invokes schema() once", () => {
            const request = new CountingSchemaRequest();

            const first = request.resolveSchema();
            const second = request.resolveSchema();

            expect(second).toBe(first);
            expect(CountingSchemaRequest.consumeBuildCount()).toBe(1);
        });

        test("two validateAgainst() runs on one instance share the single built schema — a schema tree is reusable across runs", async () => {
            const request = new CountingSchemaRequest();

            const firstRun = await request.validateAgainst({ title: "Standup" });
            const secondRun = await request.validateAgainst({ title: "Retro" });

            expect(firstRun).toEqual({ title: "Standup" });
            expect(secondRun).toEqual({ title: "Retro" });
            expect(CountingSchemaRequest.consumeBuildCount()).toBe(1);
        });

        test("the memo is per instance — separate request instances each build their own schema", async () => {
            await new CountingSchemaRequest().validateAgainst({ title: "One" });
            await new CountingSchemaRequest().validateAgainst({ title: "Two" });

            expect(CountingSchemaRequest.consumeBuildCount()).toBe(2);
        });
    });

    describe("root-level `.optional()` / `.nullable()` on a request schema", () => {
        // The base declares `schema(): SchemaValidator<any, any, any>`. The two
        // flag slots are what let a subclass return a root-modified schema at
        // all: `FieldValidator` materialises the presence flags as real declared
        // members, so against a `false` default a `.optional()` chain's literal
        // `true` is rejected as an incompatible override (TS2416) and the class
        // does not compile. `any` also keeps the base's own
        // `validateAgainst(): Promise<InferValidation<this>>` wide enough that a
        // root-modified subclass still satisfies `ValidationDefinition`.
        //
        // These cases pin both halves: the runtime payload, and — via
        // `expectTypeOf`, which `bun run typecheck` enforces and the runner
        // treats as a no-op — the inferred type that reaches userland.

        class OptionalRootRequest extends RequestValidation
        {
            public override schema()
            {
                return v.schema({ title: v.string().required() }).optional();
            }
        }

        class NullableRootRequest extends RequestValidation
        {
            public override schema()
            {
                return v.schema({ title: v.string().required() }).nullable();
            }
        }

        class PlainRootRequest extends RequestValidation
        {
            public override schema()
            {
                return v.schema({ title: v.string().required() });
            }
        }

        test("a root `.optional()` request resolves undefined for an absent payload, and `InferRequest` says so", async () => {
            const payload = await new OptionalRootRequest().validateAgainst(undefined);

            expect(payload).toBeUndefined();
            expectTypeOf(payload).toEqualTypeOf<{ title: string } | undefined>();
        });

        test("a root `.optional()` request still validates a present payload normally", async () => {
            const payload = await new OptionalRootRequest().validateAgainst({ title: "Standup" });

            expect(payload).toEqual({ title: "Standup" });
        });

        test("a root `.nullable()` request resolves null for a null payload, and `InferRequest` says so", async () => {
            const payload = await new NullableRootRequest().validateAgainst(null);

            expect(payload).toBeNull();
            expectTypeOf(payload).toEqualTypeOf<{ title: string } | null>();
        });

        test("an unmodified request payload stays narrow — the base's `any` flags widen nothing on their own", async () => {
            // The counterpart guard to the two cases above: widening the base
            // must not leak `| null | undefined` into every request's payload.
            // A subclass with an inferred `schema()` return type resolves the
            // flags to literal `false`, so its payload is exactly the object.
            const payload = await new PlainRootRequest().validateAgainst({ title: "Retro" });

            expect(payload).toEqual({ title: "Retro" });
            expectTypeOf(payload).toEqualTypeOf<{ title: string }>();
        });

        test("a root `.optional()` request does not cascade optionality into its fields — a present payload missing `title` still fails", async () => {
            // `.optional()` frees the PAYLOAD from having to be present; it
            // does not weaken the field rules once one arrives. `{}` is the
            // case that separates the two: the payload is present, so the
            // root-optional short-circuit never fires and `title` is still
            // required. Pin the message so this is the required-field branch
            // rather than a type failure on some other path.
            const errors = await captureValidationErrors(new OptionalRootRequest(), {});

            expect(errors["title"]).toEqual(["The title field is required."]);
        });
    });
});

/**
 * Drives `validateAgainst` and returns the flat error map from the
 * thrown `ValidationException`. Re-throws anything that isn't a
 * `ValidationException` (so genuine bugs in the test surface as
 * normal failures rather than getting swallowed) and fails loudly
 * if the call unexpectedly succeeds.
 */
async function captureValidationErrors(
    request: RequestValidation,
    body: unknown
): Promise<Readonly<Record<string, string[]>>>
{
    try
    {
        await request.validateAgainst(body);
    }
    catch (caught)
    {
        if (caught instanceof ValidationException)
        {
            return caught.errors;
        }

        throw caught;
    }

    throw new Error("Expected validateAgainst() to throw a ValidationException, but it returned successfully.");
}
