import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";

import { Instant } from "voltis/datetime";
import { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { RequestValidation } from "#voltis/modules/Validation/Request/RequestValidation";
import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * Integration coverage for the controller-context flow:
 *
 *   HTTP request → context.request.validate(MyRequest) → typed payload OR ValidationException
 *
 * Pure unit tests for individual rules live under `tests/Unit`.
 * This file exercises the wiring between `HttpRequest`,
 * `RequestValidation`, and the framework's `ValidationException`
 * so a regression in the seam between them is caught here rather
 * than as a confusing live-server failure.
 *
 * NOTE: `HttpRequest.test.ts` covers the malformed-JSON / wrong
 * Content-Type body-parsing path. This file complements that by
 * exercising the *validation* contract — schema overrides, custom
 * messages, attributes, async rules, nested schemas, arrays of
 * objects, and cross-field refs through the HTTP request seam.
 */

function jsonPost(body: unknown, contentType: string | null = "application/json"): HttpRequest
{
    const headers: Record<string, string> = {};
    if (contentType !== null)
    {
        headers["Content-Type"] = contentType;
    }
    return testRequest(new Request("https://voltis.test/events", {
        method:  "POST",
        headers: headers,
        body:    JSON.stringify(body),
    }));
}

function emptyPost(): HttpRequest
{
    return testRequest(new Request("https://voltis.test/events", {
        method:  "POST",
        headers: {},
    }));
}

function formPost(body: string): HttpRequest
{
    return testRequest(new Request("https://voltis.test/events", {
        method:  "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body:    body,
    }));
}

// ─── Form Requests under test ──────────────────────────────────────────

class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),
            location: v.string().optional().max(255),
            status:   v.enum(["draft", "published", "cancelled"] as const).default("draft"),
            capacity: v.number().optional().integer().between(1, 1000),
            startsAt: v.instant().required(),
            endsAt:   v.instant().required().after(v.ref("startsAt")),
            tags:     v.array(v.string().required().min(2)).optional().max(10).unique(),
            attendees: v.array({
                name:  v.string().required().min(2),
                email: v.string().required().email(),
            }).optional().max(50),
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            "title.required":          "Please provide a title for the event.",
            "endsAt.after":            "The :attribute must come after the start date.",
            "tags.*.min":              "Each tag must be at least :min characters long.",
            "attendees.*.email.email": "Each attendee needs a valid email address.",
        };
    }

    public override attributes(): Record<string, string>
    {
        return {
            startsAt: "start date",
            endsAt:   "end date",
        };
    }
}

class TrimTitleRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required().min(2),
        });
    }

    public override async prepare(rawData: unknown): Promise<unknown>
    {
        const data = (rawData ?? {}) as Record<string, unknown>;
        return {
            ...data,
            title: typeof data.title === "string" ? data.title.trim() : data.title,
        };
    }
}

// ─── Happy paths ───────────────────────────────────────────────────────

describe("HTTP controller flow — happy paths", () => {
    test("a fully valid POST body produces a typed validated payload at the call site", async () => {
        const request = jsonPost({
            title:    "Team standup",
            location: "Studio A",
            status:   "published",
            capacity: 50,
            startsAt: "2026-06-15T09:00:00Z",
            endsAt:   "2026-06-15T10:00:00Z",
            tags:     ["dev", "standup"],
            attendees: [
                { name: "Luke", email: "luke@example.com" },
                { name: "Alice", email: "alice@example.com" },
            ],
        });

        const data = await request.validate(CreateEventRequest);

        expect(data.title).toBe("Team standup");
        expect(data.status).toBe("published");
        expect(data.startsAt).toBeInstanceOf(Instant);
        expect(data.endsAt).toBeInstanceOf(Instant);
        expect(data.attendees?.[0]?.name).toBe("Luke");
    });

    test("optionals omitted from the body are absent on the validated payload; defaults are filled in", async () => {
        const request = jsonPost({
            title:    "Standup",
            startsAt: "2026-06-15T09:00:00Z",
            endsAt:   "2026-06-15T10:00:00Z",
        });

        const data = await request.validate(CreateEventRequest);

        // Default applied:
        expect(data.status).toBe("draft");
        // Optionals omitted (keys not present):
        expect(Object.prototype.hasOwnProperty.call(data, "location")).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(data, "capacity")).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(data, "tags")).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(data, "attendees")).toBe(false);
    });

    test("an empty POST body becomes {} (the request-validate contract) and validation runs against that", async () => {
        const request = emptyPost();

        let caught: unknown = null;
        try
        {
            await request.validate(CreateEventRequest);
        }
        catch (error)
        {
            caught = error;
        }

        // An empty body → {} → required fields fail. The flow surfaces
        // a ValidationException rather than a malformed-body error,
        // because there's no body to malform.
        expect(caught).toBeInstanceOf(ValidationException);
    });
});

// ─── Failure paths ─────────────────────────────────────────────────────

describe("HTTP controller flow — failure paths", () => {
    test("a ValidationException carries the flat per-field error map that DefaultExceptionHandler renders at 422", async () => {
        const request = jsonPost({});

        let caught: unknown = null;
        try
        {
            await request.validate(CreateEventRequest);
        }
        catch (error)
        {
            caught = error;
        }

        expect(caught).toBeInstanceOf(ValidationException);
        if (caught instanceof ValidationException)
        {
            // The exception itself is channel-agnostic — no
            // `statusCode` field. The 422 + JSON shape is added by
            // `DefaultExceptionHandler.render` at the HTTP boundary;
            // a separate integration test exercises that path.
            expect(caught.code).toBe("validation_failed");
            // The custom override for title.required fires here.
            expect(caught.errors.title).toEqual(["Please provide a title for the event."]);
            expect(caught.errors.startsAt).toBeDefined();
            expect(caught.errors.endsAt).toBeDefined();
        }
    });

    test("cross-field rule failure (endsAt before startsAt) uses the custom message with the :attribute override substituted", async () => {
        const request = jsonPost({
            title:    "Standup",
            startsAt: "2026-06-15T11:00:00Z",
            endsAt:   "2026-06-15T10:00:00Z",
        });

        let caught: ValidationException | null = null;
        try
        {
            await request.validate(CreateEventRequest);
        }
        catch (error)
        {
            if (error instanceof ValidationException)
            {
                caught = error;
            }
        }

        expect(caught).not.toBe(null);
        if (caught !== null)
        {
            // The custom message uses :attribute which the attributes() override
            // resolves to "end date".
            expect(caught.errors.endsAt?.[0]).toBe("The end date must come after the start date.");
        }
    });

    test("default messages on fields named in attributes() use the override (humanised path is NOT substituted)", async () => {
        const request = jsonPost({
            title:  "Standup",
            // startsAt missing — required error fires
            endsAt: "2026-06-15T10:00:00Z",
        });

        let caught: ValidationException | null = null;
        try
        {
            await request.validate(CreateEventRequest);
        }
        catch (error)
        {
            if (error instanceof ValidationException)
            {
                caught = error;
            }
        }

        expect(caught).not.toBe(null);
        if (caught !== null)
        {
            // Default required message has :attribute substituted to "start date"
            // (from attributes()), NOT the auto-humanised "starts at".
            expect(caught.errors.startsAt?.[0]).toBe("The start date field is required.");
        }
    });

    test("array-of-objects failure produces indexed paths (attendees.<index>.email) on the error map", async () => {
        const request = jsonPost({
            title:    "Standup",
            startsAt: "2026-06-15T09:00:00Z",
            endsAt:   "2026-06-15T10:00:00Z",
            attendees: [
                { name: "Luke", email: "luke@example.com" },
                { name: "Bob",  email: "not-an-email" },
            ],
        });

        let caught: ValidationException | null = null;
        try
        {
            await request.validate(CreateEventRequest);
        }
        catch (error)
        {
            if (error instanceof ValidationException)
            {
                caught = error;
            }
        }

        expect(caught).not.toBe(null);
        if (caught !== null)
        {
            const errors = caught.errors as Record<string, string[]>;
            // Wildcard message hit — the message-map's `attendees.*.email.email`
            // matched the concrete `attendees.1.email` path.
            expect(errors["attendees.1.email"]?.[0]).toBe("Each attendee needs a valid email address.");
            expect(errors["attendees.0.email"]).toBeUndefined();
        }
    });

    test("array uniqueness failure on the parent array path", async () => {
        const request = jsonPost({
            title:    "Standup",
            startsAt: "2026-06-15T09:00:00Z",
            endsAt:   "2026-06-15T10:00:00Z",
            tags:     ["dev", "dev"], // duplicate
        });

        let caught: ValidationException | null = null;
        try
        {
            await request.validate(CreateEventRequest);
        }
        catch (error)
        {
            if (error instanceof ValidationException)
            {
                caught = error;
            }
        }

        expect(caught).not.toBe(null);
        if (caught !== null)
        {
            expect(caught.errors.tags?.[0]).toContain("unique");
        }
    });

    test("multiple unrelated failures all surface together (no implicit bail at the schema level)", async () => {
        const request = jsonPost({
            // every required field missing or wrong
            title:    "x",        // too short
            capacity: 9999,       // out of .between(1, 1000)
            startsAt: "bad",      // not a valid date
            // endsAt missing entirely
        });

        let caught: ValidationException | null = null;
        try
        {
            await request.validate(CreateEventRequest);
        }
        catch (error)
        {
            if (error instanceof ValidationException)
            {
                caught = error;
            }
        }

        expect(caught).not.toBe(null);
        if (caught !== null)
        {
            // Without an explicit `.bailOnFirstError()`, every field is
            // visited and every failure is collected.
            expect(Object.keys(caught.errors).length).toBeGreaterThanOrEqual(3);
        }
    });
});

// ─── prepare() integration ─────────────────────────────────────────────

describe("HTTP controller flow — prepare() override is honoured before validation", () => {
    test("an async prepare() that trims the title lets a whitespace-padded value pass min length", async () => {
        const request = jsonPost({ title: "   Standup   " });

        const data = await request.validate(TrimTitleRequest);

        // After prepare(): "Standup" (trimmed, 7 chars) — passes min(2).
        expect(data.title).toBe("Standup");
    });

    test("a prepared value that's still invalid surfaces the validation error normally", async () => {
        const request = jsonPost({ title: "   x   " });   // trims to "x", 1 char, fails min(2)

        let caught: ValidationException | null = null;
        try
        {
            await request.validate(TrimTitleRequest);
        }
        catch (error)
        {
            if (error instanceof ValidationException)
            {
                caught = error;
            }
        }

        expect(caught).not.toBe(null);
        if (caught !== null)
        {
            expect(caught.errors.title?.[0]).toContain("at least 2");
        }
    });
});

// ─── Type inference at the call site ───────────────────────────────────

describe("HTTP controller flow — type inference at the call site", () => {
    // These tests are mainly assertions about compile-time shape rather
    // than runtime behaviour. They survive in the test runner by
    // exercising the typed values; if the inferred shape ever changes,
    // these break at compile time.

    test("`request.validate(MyRequest)` returns the inferred narrow shape, not `any`", async () => {
        const request = jsonPost({
            title:    "Standup",
            startsAt: "2026-06-15T09:00:00Z",
            endsAt:   "2026-06-15T10:00:00Z",
        });

        const data = await request.validate(CreateEventRequest);

        // Compile-time assignments — these would fail to compile if
        // the inference ever degraded to `any`.
        const title: string = data.title;
        const startsAt: Instant = data.startsAt;
        const status: "draft" | "published" | "cancelled" = data.status;

        expect(title).toBe("Standup");
        expect(startsAt).toBeInstanceOf(Instant);
        expect(status).toBe("draft");
    });

    test("optional fields infer as `key?: T` so the controller has to narrow before use", async () => {
        const request = jsonPost({
            title:    "Standup",
            startsAt: "2026-06-15T09:00:00Z",
            endsAt:   "2026-06-15T10:00:00Z",
        });

        const data = await request.validate(CreateEventRequest);

        // `location` is optional; the inferred type is `string | undefined`.
        // The cast below would fail to compile if the field were inferred
        // as required.
        const location: string | undefined = data.location;

        expect(location).toBeUndefined();
    });
});

describe("HTTP controller flow — prepare() over a frozen body", () => {
    // Regression: the parsed body views are deep-frozen read-models, but `prepare()`
    // may reshape the body in place. `HttpRequest.validate()` hands the pipeline a private
    // mutable snapshot (JSON: a structuredClone; forms: the schema-guided coercion walk's fresh
    // tree), so an in-place `prepare()` works over a real (frozen) HTTP body — and the shared
    // views are never handed to `prepare()`, so they stay frozen and untouched.

    class MutateInPlaceRequest extends RequestValidation
    {
        public override schema()
        {
            return v.schema({ email: v.string().required().email() });
        }

        public override async prepare(rawData: unknown): Promise<unknown>
        {
            // Mutates the body in place — this throws if `validate()` hands `prepare()` the frozen
            // `request.json()` object directly instead of a mutable copy.
            const record = rawData as Record<string, unknown>;
            record.email = (record.email as string).trim().toLowerCase();
            return record;
        }
    }

    test("an in-place prepare() succeeds over a frozen JSON body, and request.json() stays frozen and untouched", async () => {
        const request = jsonPost({ email: "  Luke@Example.com  " });

        const data = await request.validate(MutateInPlaceRequest);

        // prepare() reshaped its mutable copy — the validated payload reflects the trim + lowercase.
        expect(data.email).toBe("luke@example.com");

        // The shared read-model was never handed to prepare(): request.json() is still frozen and
        // still carries the original, un-reshaped value.
        const body = await request.json<{ email: string }>();
        expect(Object.isFrozen(body)).toBe(true);
        expect(body.email).toBe("  Luke@Example.com  ");
    });

    test("an in-place prepare() succeeds over a frozen form body, and the shared body view stays frozen and untouched", async () => {
        // The form-path twin: the mutable snapshot here is the schema-guided
        // coercion walk's fresh tree, not a structuredClone — prepare() must
        // be able to reshape it in place all the same.
        const request = formPost("email=%20%20Luke%40Example.com%20%20");

        const data = await request.validate(MutateInPlaceRequest);

        expect(data.email).toBe("luke@example.com");

        const view = await request.body.all();
        expect(Object.isFrozen(view)).toBe(true);
        expect(view.email).toBe("  Luke@Example.com  ");
    });

    class AgeAwarePrepareRequest extends RequestValidation
    {
        private static receivedAgeType: string | null = null;

        // Consume-style read: returns the recorded type and clears it, so
        // each test starts clean and TypeScript's control-flow narrowing
        // (which cannot see prepare()'s write happening inside validate())
        // never pins the static to `null` at the assertion site.
        public static consumeReceivedAgeType(): string | null
        {
            const receivedAgeType = AgeAwarePrepareRequest.receivedAgeType;
            AgeAwarePrepareRequest.receivedAgeType = null;
            return receivedAgeType;
        }

        public override schema()
        {
            return v.schema({ age: v.number().integer() });
        }

        public override async prepare(rawData: unknown): Promise<unknown>
        {
            // Records what prepare() received so the test below can pin the
            // form-path ordering: expand → transform → coerce → prepare →
            // schema. The wire string "29" must already be a number here.
            const record = rawData as Record<string, unknown>;
            AgeAwarePrepareRequest.receivedAgeType = typeof record.age;
            record.age = (record.age as number) + 1;
            return record;
        }
    }

    test("prepare() receives the coerced form body — wire strings are already typed when the hook runs", async () => {
        const request = formPost("age=29");

        const data = await request.validate(AgeAwarePrepareRequest);

        expect(AgeAwarePrepareRequest.consumeReceivedAgeType()).toBe("number");
        expect(data.age).toBe(30);
    });
});
