import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";

import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { MalformedInputException } from "@voltis/modules/Http/Exceptions/MalformedInputException";
import { UnsafeInputKeyException } from "@voltis/modules/Http/Exceptions/UnsafeInputKeyException";
import { RequestBodyAlreadyStreamedError } from "@voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyStreamedError";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { v } from "@voltis/modules/Validation/Helpers/v";
import { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { StringLeafWalker } from "@voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";
import type { InputTransformRunner } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";

// `BodyInputs` is the async typed accessor for request body fields.
// Three sources feed it — JSON, `application/x-www-form-urlencoded`,
// and `multipart/form-data` — and the accessor presents a single
// uniform `Record<string, unknown>` view across all three. Tests
// exercise every detection branch, every accessor method against
// every body shape, and the typed-coercion paths that bridge to the
// `v.*` validator vocabulary.
//
// Construction goes through `HttpRequest.fromBunRequest` so the
// wiring of `request.body` is exercised alongside the accessor
// itself.

function jsonRequest(payload: unknown, contentType: string = "application/json"): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": contentType },
        body:    JSON.stringify(payload),
    }));
}

/**
 * A JSON request whose body text is sent exactly as written: for a
 * number `JSON.stringify` cannot write, such as 9007199254740993,
 * which a script holds only as its rounded neighbour.
 */
function jsonTextRequest(bodyText: string): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    bodyText,
    }));
}

function urlencodedRequest(body: string): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body:    body,
    }));
}

function bodylessRequest(): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method: "GET",
    }));
}

describe("BodyInputs", () => {
    describe("content-type detection — selecting the right parsing branch", () => {
        // `BodyInputs.buildView` inspects the Content-Type header to
        // decide between JSON, FormData, and empty-view paths. Each
        // case below pins one branch.

        test("application/json → parsed as JSON, object becomes the view directly", async () => {
            const request = jsonRequest({ email: "a@b.c", age: 25 });

            const all = await request.body.all();

            expect(all).toEqual({ email: "a@b.c", age: 25 });
        });

        test("a `+json` structured-suffix Content-Type (RFC 6839) is also parsed as JSON", async () => {
            // JSON-API, JSON-LD, HAL, vendor-specific JSON types all
            // carry a `+json` suffix. Same path as `application/json`
            // — pinning so a future refactor can't accidentally
            // drop the suffix branch.
            const request = jsonRequest({ email: "a@b.c" }, "application/vnd.api+json");

            const value = await request.body.get("email");

            expect(value).toBe("a@b.c");
        });

        test("application/x-www-form-urlencoded → parsed as form data, flattened to a record", async () => {
            const request = urlencodedRequest("name=Alice&age=30");

            const all = await request.body.all();

            expect(all).toEqual({ name: "Alice", age: "30" });
        });

        test("a Content-Type with a charset parameter is still recognised (charset is ignored)", async () => {
            // `application/json; charset=utf-8` is the most common
            // production Content-Type. The detection must use the
            // media type alone, not the full header string.
            const request = jsonRequest({ ok: true }, "application/json; charset=utf-8");

            const value = await request.body.get("ok");

            expect(value).toBe(true);
        });

        test("a missing Content-Type is treated as JSON (matches HttpRequest.parseJsonBody convention)", async () => {
            // Many simple clients (curl with `--data`, ad-hoc fetch
            // calls) omit the header. Rejecting them outright would
            // be too aggressive — the convention is to permit the
            // omission and rely on the JSON parser to fail loudly if
            // the body genuinely isn't JSON.
            const request = testRequest(new Request("https://voltis.test/items", {
                method: "POST",
                body:   JSON.stringify({ key: "value" }),
            }));

            const value = await request.body.get("key");

            expect(value).toBe("value");
        });

        test("a body-less request resolves every accessor to an empty view", async () => {
            // The early-return for `!hasBody`. No content-type
            // sniffing, no parser invocation, no errors — just an
            // empty record. Critical for GET requests.
            const request = bodylessRequest();

            expect(await request.body.get("x")).toBeNull();
            expect(await request.body.has("x")).toBe(false);
            expect(await request.body.filled("x")).toBe(false);
            expect(await request.body.all()).toEqual({});
        });

        test("an unsupported Content-Type (`text/plain`) resolves to an empty view, NOT a parse error", async () => {
            // Pin: `text/plain` is a legitimate body type but it's
            // not key-addressable. Throwing on access would surprise
            // callers who write defensive `if (request.body.has(...))`
            // checks. Returning an empty view is the principle-of-
            // least-surprise default; callers wanting the raw text
            // have `request.text()`.
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "text/plain" },
                body:    "raw text payload",
            }));

            expect(await request.body.all()).toEqual({});
            expect(await request.body.get("anything")).toBeNull();
        });
    });

    describe("malformed bodies surface the body layer's typed 400", () => {
        // BodyInputs routes a JSON-declared body through the same
        // HttpRequestBody.json() the whole-body accessor uses, so a body
        // that cannot be parsed rejects with MalformedBodyException (400)
        // — never an untyped SyntaxError escaping a field read as a 500.
        // The empty-view contracts above are different cases: they cover
        // bodies that parse fine but are not key-addressable, or types
        // BodyInputs deliberately does not parse.

        test("Regression: a field read on a malformed JSON body rejects with MalformedBodyException, not an untyped SyntaxError", async () => {
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    "{ this is not json",
            }));

            let caught: unknown = null;
            try
            {
                await request.body.get("title");
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedBodyException);
            if (caught instanceof MalformedBodyException)
            {
                expect(caught.message).toContain("not valid JSON");
                expect(caught.cause).toBeInstanceOf(SyntaxError);
            }
        });

        test("a malformed multipart body (declared boundary never present) rejects field reads with MalformedBodyException from the form decoder", async () => {
            // The form branch of buildView shares the same typed contract
            // as the JSON branch: the decoder's rejection is wrapped at
            // the body layer, with the decoder's reason on `cause`.
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "multipart/form-data; boundary=expected-boundary" },
                body:    "this is not multipart at all",
            }));

            let caught: unknown = null;
            try
            {
                await request.body.get("title");
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedBodyException);
            if (caught instanceof MalformedBodyException)
            {
                expect(caught.message).toContain("not valid form data");
            }
        });
    });

    describe("non-object JSON bodies collapse to an empty view", () => {
        // JSON-valid but non-object root types aren't key-addressable.
        // Per the design, `BodyInputs` surfaces them as an empty view
        // and points callers at `request.json()` for raw access.

        test("a JSON array body resolves to an empty view (`request.json()` remains the escape hatch)", async () => {
            const request = jsonRequest([1, 2, 3]);

            expect(await request.body.all()).toEqual({});
            expect(await request.body.get("0")).toBeNull();
        });

        test("a JSON scalar body (`\"hello\"`) resolves to an empty view", async () => {
            const request = jsonRequest("hello");

            expect(await request.body.all()).toEqual({});
        });

        test("a JSON null body resolves to an empty view", async () => {
            // Distinct case from an absent body — the request DID
            // carry a body, it just resolved to `null`. The accessor
            // treats it the same as a non-object body: empty view,
            // raw access via `request.json()`.
            const request = jsonRequest(null);

            expect(await request.body.all()).toEqual({});
        });

        test("a JSON empty object resolves to an empty view (but is structurally a real object)", async () => {
            // The boundary between "real but empty object" and
            // "non-object collapsed". `{}` is a real object, so the
            // view is `{}`, and `has(name)` for any name returns
            // false because the object has no keys.
            const request = jsonRequest({});

            expect(await request.body.all()).toEqual({});
            expect(await request.body.has("anything")).toBe(false);
        });
    });

    describe("get(name) — single-value lookup", () => {
        test("JSON: returns the value with its native JSON type intact (numbers stay numbers)", async () => {
            // Distinct from URL-encoded bodies where every value is
            // a string. Pinning so a future refactor that
            // accidentally string-ified JSON values would fail
            // here.
            const request = jsonRequest({ age: 25, name: "Alice", active: true });

            expect(await request.body.get("age")).toBe(25);
            expect(await request.body.get("name")).toBe("Alice");
            expect(await request.body.get("active")).toBe(true);
        });

        test("JSON: returns null for an absent key", async () => {
            const request = jsonRequest({ name: "Alice" });

            expect(await request.body.get("missing")).toBeNull();
        });

        test("JSON: an explicit null value returns null too — `has` is the accessor that distinguishes the two", async () => {
            // `{ x: null }` and missing-key both resolve to null
            // via `get`. The distinction is exposed via `has`, which
            // returns true for the explicit-null case and false for
            // the missing case. Documenting the contract here so a
            // caller relying on `get(...) === null` to detect
            // "absent" knows to reach for `has` instead.
            const request = jsonRequest({ x: null });

            expect(await request.body.get("x")).toBeNull();
            expect(await request.body.has("x")).toBe(true);
            expect(await request.body.has("missing")).toBe(false);
        });

        test("urlencoded: returns the string value", async () => {
            const request = urlencodedRequest("name=Alice");

            expect(await request.body.get("name")).toBe("Alice");
        });

        test("urlencoded: returns null for an absent key", async () => {
            const request = urlencodedRequest("name=Alice");

            expect(await request.body.get("missing")).toBeNull();
        });

        test("urlencoded: repeated keys collapse to last-value-wins (matches FormData iteration order)", async () => {
            // FormData entries are emitted in insertion order; the
            // last write to a key wins when we flatten to a record.
            // Pinning the contract because the alternative
            // (first-wins, array grouping) would surprise callers.
            const request = urlencodedRequest("tag=a&tag=b&tag=c");

            expect(await request.body.get("tag")).toBe("c");
        });
    });

    describe("has(name) and filled(name)", () => {
        test("has(): present key returns true even when value is null (explicit-null counts as present)", async () => {
            const request = jsonRequest({ x: null });

            expect(await request.body.has("x")).toBe(true);
        });

        test("has(): present key returns true even when value is the empty string", async () => {
            const request = jsonRequest({ name: "" });

            expect(await request.body.has("name")).toBe(true);
        });

        test("has(): absent key returns false", async () => {
            const request = jsonRequest({ name: "Alice" });

            expect(await request.body.has("missing")).toBe(false);
        });

        test("filled(): null and undefined count as empty", async () => {
            const request = jsonRequest({ a: null });

            expect(await request.body.filled("a")).toBe(false);
            expect(await request.body.filled("missing")).toBe(false);
        });

        test("filled(): the empty string counts as empty", async () => {
            const request = jsonRequest({ name: "" });

            expect(await request.body.filled("name")).toBe(false);
        });

        test("filled(): an empty array counts as empty (the user submitted no items)", async () => {
            // Pin: `[]` is structurally a real value but the user
            // submitted "no entries". Treating it as empty matches
            // the common "did the form have anything for this
            // multi-select?" check.
            const request = jsonRequest({ tags: [] });

            expect(await request.body.filled("tags")).toBe(false);
        });

        test("filled(): an empty object {} counts as FILLED — the boundary case agreed during API design", async () => {
            // The user-facing distinction: `{}` represents a real
            // (if intentionally empty) object value (e.g.
            // `settings: {}` to clear every setting in a PATCH). A
            // `[]` is "no entries"; a `{}` is "an entity with no
            // properties". The two have different meanings on the
            // wire and the accessor reflects that.
            const request = jsonRequest({ settings: {} });

            expect(await request.body.filled("settings")).toBe(true);
        });

        test("filled(): the literal 0 counts as filled (numeric zero is a meaningful value)", async () => {
            // Canary against a naive `!!value` truthy check. `0` is
            // a real submitted value — think pricing tiers,
            // pagination, percentage offsets.
            const request = jsonRequest({ count: 0 });

            expect(await request.body.filled("count")).toBe(true);
        });

        test("filled(): the literal false counts as filled (boolean false is a meaningful value)", async () => {
            // Same canary for booleans. A `subscribed: false` is a
            // user explicitly choosing not to subscribe — that
            // submission is meaningful and must not be confused
            // with an absent field.
            const request = jsonRequest({ subscribed: false });

            expect(await request.body.filled("subscribed")).toBe(true);
        });

        test("filled(): a non-empty string with content counts as filled", async () => {
            const request = jsonRequest({ name: "Alice" });

            expect(await request.body.filled("name")).toBe(true);
        });
    });

    describe("only(names) / except(names) / all() — projections", () => {
        test("only() returns just the named keys, omitting any that are absent", async () => {
            const request = jsonRequest({ a: 1, b: 2, c: 3 });

            const result = await request.body.only(["a", "c", "missing"]);

            expect(result).toEqual({ a: 1, c: 3 });
        });

        test("only() preserves native JSON types (numbers stay numbers)", async () => {
            // Distinguishing from urlencoded — `only` on a JSON
            // body must not stringify values during the projection.
            const request = jsonRequest({ age: 25, active: true });

            const result = await request.body.only(["age", "active"]);

            expect(result).toEqual({ age: 25, active: true });
        });

        test("except() returns every key not in the exclusion list", async () => {
            const request = jsonRequest({ a: 1, b: 2, c: 3 });

            const result = await request.body.except(["b"]);

            expect(result).toEqual({ a: 1, c: 3 });
        });

        test("all() returns a frozen object, even when populated", async () => {
            const request = jsonRequest({ a: 1 });

            const result = await request.body.all();

            expect(Object.isFrozen(result)).toBe(true);
        });

        test("all() for a nested JSON body is frozen at every depth, not only the top level", async () => {
            // Regression: before the JSON view was deep-frozen, only the top-level record was
            // frozen, so `(await request.body.all()).user.role = "admin"` silently corrupted the
            // shared, memoised read-model. This pins the nested freeze that closes that gap and
            // keeps the JSON view consistent with the deep-frozen form / query views.
            const request = jsonRequest({ user: { role: "user" }, tags: ["a", "b"] });

            const result = await request.body.all() as { user: { role: string }; tags: string[] };

            expect(Object.isFrozen(result)).toBe(true);
            expect(Object.isFrozen(result.user)).toBe(true);
            expect(Object.isFrozen(result.tags)).toBe(true);
            expect(() => { result.user.role = "admin"; }).toThrow(TypeError);
        });

        test("only() / except() also return frozen objects (snapshot semantics)", async () => {
            const request = jsonRequest({ a: 1, b: 2 });

            expect(Object.isFrozen(await request.body.only(["a"]))).toBe(true);
            expect(Object.isFrozen(await request.body.except(["a"]))).toBe(true);
        });

        test("all() on a urlencoded body resolves to string values across the board", async () => {
            // The type-uniformity pin: urlencoded means strings.
            // JSON means native types. `all()` faithfully reports
            // both without trying to "fix" either.
            const request = urlencodedRequest("name=Alice&age=30");

            expect(await request.body.all()).toEqual({ name: "Alice", age: "30" });
        });
    });

    describe("as(name, validator) — typed coercion against a v.* validator", () => {
        // The headline feature: hand a single wire field through
        // the validator vocabulary and get a typed value back. Tests
        // mirror the QueryInputs typed-coercion suite — JSON bodies
        // pass values through with native types intact (coercer
        // short-circuits on non-strings); urlencoded bodies are
        // strings and run through the coercer the same as query
        // params.

        describe("happy paths — JSON bodies", () => {
            test("v.string().email() accepts a valid email from a JSON body", async () => {
                const request = jsonRequest({ email: "alice@example.com" });

                const result = await request.body.as("email", v.string().email());

                expect(result).toBe("alice@example.com");
            });

            test("v.number().integer() accepts a JSON number directly (coercer short-circuits on non-string)", async () => {
                // Critical pin: JSON numbers don't go through the
                // string-coercion path. The validator sees the raw
                // `25` and accepts it. A regression that coerced
                // numbers through `Number(...)` would still produce
                // 25 here (and so look fine!) but would fail more
                // subtle cases — that's why InputValueCoercer has
                // its own dedicated tests for the no-touch contract.
                const request = jsonRequest({ age: 25 });

                const result = await request.body.as("age", v.number().integer());

                expect(result).toBe(25);
            });

            test("v.boolean() accepts a JSON boolean directly", async () => {
                const request = jsonRequest({ active: true });

                const result = await request.body.as("active", v.boolean());

                expect(result).toBe(true);
            });

            test("v.enum([...]) accepts a valid enum string from JSON", async () => {
                const request = jsonRequest({ status: "draft" });

                const result = await request.body.as("status", v.enum(["draft", "published"]));

                expect(result).toBe("draft");
            });
        });

        describe("happy paths — urlencoded bodies (strings on the wire)", () => {
            test("v.number().integer() coerces a urlencoded string to a number", async () => {
                // The flagship form-body coercion case. `age=30`
                // arrives as the string `"30"`; the coercer
                // recognises NumberField and converts.
                const request = urlencodedRequest("age=30");

                const result = await request.body.as("age", v.number().integer());

                expect(result).toBe(30);
            });

            test("v.boolean() coerces 'yes' to true (closed token set, urlencoded path)", async () => {
                const request = urlencodedRequest("subscribed=yes");

                const result = await request.body.as("subscribed", v.boolean());

                expect(result).toBe(true);
            });

            test("v.boolean() coerces 'off' to false", async () => {
                const request = urlencodedRequest("subscribed=off");

                const result = await request.body.as("subscribed", v.boolean());

                expect(result).toBe(false);
            });

            test("v.string().email() handles URL-decoded values correctly", async () => {
                // Pin: FormData parsing decodes the value before it
                // reaches the accessor, so `%40` becomes `@`.
                const request = urlencodedRequest("email=alice%40example.com");

                const result = await request.body.as("email", v.string().email());

                expect(result).toBe("alice@example.com");
            });
        });

        describe("optional / nullable handling", () => {
            test("an absent key with .optional() resolves to undefined", async () => {
                const request = jsonRequest({ other: "x" });

                const result = await request.body.as("missing", v.string().optional());

                expect(result).toBeUndefined();
            });

            test("an explicit null with .nullable() resolves to null", async () => {
                // JSON-only path — urlencoded can't carry null
                // (everything's a string). Pin that the validator's
                // null-handling fires correctly when the JSON body
                // carries an explicit null.
                const request = jsonRequest({ name: null });

                const result = await request.body.as("name", v.string().nullable());

                expect(result).toBeNull();
            });

            test("an absent key on a required validator throws ValidationException", async () => {
                let caught: unknown = null;
                try
                {
                    await jsonRequest({ other: "x" }).body.as("name", v.string());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.name!.join(" ")).toContain("required");
                }
            });

            test("an absent key with a .default() validator resolves to the default", async () => {
                // `.default()` is the third presence mode on a body
                // field too — an absent key yields the configured
                // default rather than undefined or a thrown error.
                const request = jsonRequest({ other: "x" });

                const result = await request.body.as("page", v.number().integer().default(10));

                expect(result).toBe(10);
            });

            test("a .default() resolves even on a body-less request (empty view + default)", async () => {
                // The combination case: a `GET` with no body resolves
                // to an empty view, so every key is absent — and a
                // `.default()` validator still produces its default.
                // Pins that the empty-view path and the default path
                // compose correctly.
                const request = bodylessRequest();

                const result = await request.body.as("page", v.number().integer().default(5));

                expect(result).toBe(5);
            });
        });

        describe("failure paths — pinned by error message, not just `.ok === false`", () => {
            test("Regression: a JSON body's 9007199254740993 parses to 2^53, which .integer() refuses with its safe-range message — never handed on as that neighbouring id", async () => {
                // The JSON path hands the parsed number to the field
                // untouched, and the parse has already rounded the
                // client's 9007199254740993 to 9007199254740992,
                // another id. The integer rule's safe-integer check
                // is what refuses it.
                const request = jsonTextRequest('{"id": 9007199254740993}');

                expect(await request.body.get("id")).toBe(2 ** 53);

                let caught: unknown = null;
                try
                {
                    await request.body.as("id", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.id).toEqual(["Must be an integer between -9007199254740991 and 9007199254740991."]);
                }
            });

            test("non-numeric JSON value rejected by the NumberField type check, not by any later rule", async () => {
                // The JSON path's type-check pin. A string `"abc"`
                // in a JSON field declared as a number must fail
                // with the type-check message, NOT with a rule
                // message — a regression that started accepting
                // strings as numbers via silent coercion would shift
                // the failure to a later rule.
                let caught: unknown = null;
                try
                {
                    await jsonRequest({ age: "abc" }).body.as("age", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.age!.join(" ")).toContain("must be a number");
                }
            });

            test("urlencoded empty value rejected by NumberField type check, NOT silently coerced to 0", async () => {
                // The mirror of the QueryInputs empty-string canary,
                // on the form-encoded body path. `age=` would have
                // been the silent-coercion footgun pre-fix
                // (`Number("") === 0` → permissive `v.number()`
                // would have accepted zero).
                let caught: unknown = null;
                try
                {
                    await urlencodedRequest("age=").body.as("age", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.age!.join(" ")).toContain("must be a number");
                }
            });

            test("urlencoded whitespace-only value rejected by NumberField type check, NOT silently coerced to 0", async () => {
                // Sister canary at the BodyInputs layer for the
                // `Number("   ") === 0` footgun. The trimmed-length
                // guard in the coercer is the single defence; this
                // test ensures the guard is reachable through the
                // form-encoded body path so a future change that
                // bypassed the coercer would surface here.
                let caught: unknown = null;
                try
                {
                    await urlencodedRequest("age=%20%20%20").body.as("age", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.age!.join(" ")).toContain("must be a number");
                }
            });

            test("invalid email rejected by the EmailRule (not by the StringField type check)", async () => {
                let caught: unknown = null;
                try
                {
                    await jsonRequest({ email: "not-an-email" }).body.as("email", v.string().email());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.email!.join(" ")).toContain("valid email");
                }
            });

            test("urlencoded value rejected when it can't be coerced to a known boolean token", async () => {
                let caught: unknown = null;
                try
                {
                    await urlencodedRequest("subscribed=maybe").body.as("subscribed", v.boolean());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.subscribed!.join(" ")).toContain("must be a boolean");
                }
            });
        });
    });

    describe("tryAs(name, validator) — Result-flavoured coercion", () => {
        test("returns Result.ok(value) on successful coercion + validation", async () => {
            const result = await jsonRequest({ age: 25 }).body.tryAs("age", v.number().integer());

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBe(25);
            }
        });

        test("returns Result.ok(null) for an absent key with an optional validator (matches tryDateHeader convention)", async () => {
            const result = await jsonRequest({ other: "x" }).body.tryAs("name", v.string().optional());

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBeNull();
            }
        });

        test("returns Result.error(ValidationException) on validation failure, with the per-field error map populated", async () => {
            // Pin both the error class and the contents of the
            // structured error map — the caller needs both to
            // surface useful diagnostics.
            const result = await jsonRequest({ age: "abc" }).body.tryAs("age", v.number().integer());

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(ValidationException);
                expect(result.error.errors.age!.join(" ")).toContain("must be a number");
            }
        });
    });

    describe("body parsing is cached — repeated accessor calls don't re-read the stream", () => {
        // `HttpRequestBody.json` memoises its promise; `BodyInputs`
        // additionally caches its own parsed-view promise. Together
        // they guarantee that the body stream is read exactly once
        // per request, regardless of how many accessor calls hit it.
        // Pinning the contract because a regression that re-read the
        // stream would surface as a hard runtime error
        // ("body already consumed") on second access.

        test("multiple sequential calls to body accessors do not throw stream-consumed errors", async () => {
            const request = jsonRequest({ email: "a@b.c", age: 25, active: true });

            const email = await request.body.get("email");
            const age = await request.body.as("age", v.number().integer());
            const hasActive = await request.body.has("active");
            const all = await request.body.all();

            expect(email).toBe("a@b.c");
            expect(age).toBe(25);
            expect(hasActive).toBe(true);
            expect(all).toEqual({ email: "a@b.c", age: 25, active: true });
        });

        test("calling request.json() and then request.body.get() does not double-read (shared HttpRequestBody cache)", async () => {
            // The integration pin: the whole-body parser
            // (`request.json()`) and the field-level accessor
            // (`request.body.get(...)`) share the same underlying
            // `HttpRequestBody` instance. Both can be used in any
            // order without stream-consumption errors.
            const request = jsonRequest({ x: 1 });

            const json = await request.json();
            const x = await request.body.get("x");

            expect(json).toEqual({ x: 1 });
            expect(x).toBe(1);
        });

        test("calling request.body.get() and then request.json() also works (the inverse order)", async () => {
            // Mirror of the previous test — pinning both orderings
            // because a one-way cache (e.g. `body.x` warms but
            // `json()` doesn't) would pass one and fail the other.
            const request = jsonRequest({ x: 1 });

            const x = await request.body.get("x");
            const json = await request.json();

            expect(x).toBe(1);
            expect(json).toEqual({ x: 1 });
        });
    });

    describe("multipart/form-data integration — file parts and string parts coexist", () => {
        // The richer FormData path. Files come through unchanged
        // as `File` instances; string parts go through the standard
        // form-data flattening.

        function multipartRequest(formData: FormData): HttpRequest
        {
            return testRequest(new Request("https://voltis.test/upload", {
                method: "POST",
                body:   formData,
            }));
        }

        test("string parts in a multipart body appear in the flattened view", async () => {
            const fd = new FormData();
            fd.set("name", "Alice");
            fd.set("age", "30");
            const request = multipartRequest(fd);

            const all = await request.body.all();

            expect(all.name).toBe("Alice");
            expect(all.age).toBe("30");
        });

        test("File parts in a multipart body appear as File instances in the flattened view", async () => {
            // Pin: the accessor does not transform File parts.
            // A richer `UploadedFile` abstraction is a separate
            // future concern; this surface intentionally passes
            // File parts straight through.
            const fd = new FormData();
            fd.set("avatar", new File(["pixels"], "avatar.png", { type: "image/png" }));
            const request = multipartRequest(fd);

            const avatar = await request.body.get("avatar");

            expect(avatar).toBeInstanceOf(File);
            if (avatar instanceof File)
            {
                expect(avatar.name).toBe("avatar.png");
                expect(avatar.type).toBe("image/png");
            }
        });

        test("string-part coercion works the same as urlencoded (NumberField path)", async () => {
            // Demonstrates the type-uniformity claim across the two
            // form-encoded bodies: multipart string parts and
            // urlencoded values both arrive as strings and both
            // route through the same coercion path.
            const fd = new FormData();
            fd.set("count", "42");
            const request = multipartRequest(fd);

            const count = await request.body.as("count", v.number().integer());

            expect(count).toBe(42);
        });
    });

    describe("prototype safety — inherited members never leak through the data view", () => {
        // Regression: the parsed view used to be a plain object that
        // inherited from `Object.prototype`, and `get()` read
        // `view[name]` without a `hasOwnProperty` guard. As a result
        // `body.get("toString")` returned the inherited function
        // instead of null, contradicting `has("toString") === false`
        // and handing back a truthy value for a key the client never
        // submitted — a footgun for any `body.get(userSuppliedKey)`.
        // The fix guards `get()` with `hasOwnProperty` AND builds the
        // view with a null prototype, so no accessor — nor a caller
        // poking the returned object — can surface an inherited member.

        const inheritedNames = ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__", "isPrototypeOf"];

        test("get() returns null for every Object.prototype member name — not the inherited function", async () => {
            // The headline case. A body with unrelated data must not
            // expose any prototype member through get().
            const request = jsonRequest({ realField: "value" });

            for (const name of inheritedNames)
            {
                expect(await request.body.get(name)).toBeNull();
            }
        });

        test("get() and has() agree on prototype member names (both treat them as absent)", async () => {
            // The contradiction the bug created: has() correctly
            // returned false (it always guarded with hasOwnProperty)
            // while get() returned the inherited member. Pin that the
            // two now agree.
            const request = jsonRequest({ realField: "value" });

            for (const name of inheritedNames)
            {
                expect(await request.body.has(name)).toBe(false);
                expect(await request.body.get(name)).toBeNull();
            }
        });

        test("filled() and only() also treat prototype member names as absent", async () => {
            const request = jsonRequest({ realField: "value" });

            expect(await request.body.filled("toString")).toBe(false);
            expect(await request.body.only(["toString", "constructor"])).toEqual({});
        });

        test("as() treats a prototype member name as an absent key (required validator throws)", async () => {
            // Pins that typed coercion sees prototype keys as absent
            // too — a required validator must reject rather than
            // coercing the inherited function.
            const request = jsonRequest({ realField: "value" });

            let caught: unknown = null;
            try
            {
                await request.body.as("toString", v.string());
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(ValidationException);
            if (caught instanceof ValidationException)
            {
                // Pin both the offending field key and its message.
                // Note: accessing `errors.toString` directly resolves
                // to `Object.prototype.toString` at the type level
                // (the same inherited-member shadowing this whole
                // feature guards against, surfacing in the type
                // system) — so collect the messages via Object.values
                // instead, which is also key-name agnostic.
                expect(Object.keys(caught.errors)).toContain("toString");
                expect(Object.values(caught.errors).flat().join(" ")).toContain("required");
            }
        });

        test("the object returned by all() has a null prototype — caller-side poking can't reach inherited members either", async () => {
            // The accessor-level guards protect get()/has()/etc., but
            // they cannot protect a caller who does
            // `(await body.all())[untrustedKey]`. The null-prototype
            // view closes that surface: the returned map genuinely has
            // no `toString`, `constructor`, etc.
            const request = jsonRequest({ realField: "value" });

            const all = await request.body.all();

            expect(Object.getPrototypeOf(all)).toBeNull();
            expect((all as Record<string, unknown>)["toString"]).toBeUndefined();
            expect((all as Record<string, unknown>)["__proto__"]).toBeUndefined();
        });

        test("only() / except() results also have a null prototype", async () => {
            const request = jsonRequest({ a: 1, b: 2 });

            expect(Object.getPrototypeOf(await request.body.only(["a"]))).toBeNull();
            expect(Object.getPrototypeOf(await request.body.except(["a"]))).toBeNull();
        });

        test("a body that legitimately contains a `toString` key returns it — the guard distinguishes own from inherited", async () => {
            // The fix must not over-reach: a client that genuinely
            // submits a field named "toString" should get its value
            // back, because it is an OWN property of the parsed body,
            // not the inherited function.
            const request = jsonRequest({ toString: "my-custom-value" });

            expect(await request.body.get("toString")).toBe("my-custom-value");
            expect(await request.body.has("toString")).toBe(true);
        });

        test("a JSON body carrying a `__proto__` key is refused with a 400 UnsafeInputKeyException, and Object.prototype is untouched", async () => {
            // The security pin. NOTE the fixture uses a RAW JSON
            // string, not a JS object literal: `{ "__proto__": X }`
            // in source is the prototype-SETTER syntax (even quoted),
            // so it would never produce an own key and would
            // serialise to "{}". A real wire payload is a string, and
            // `JSON.parse('{"__proto__": ...}')` produces a genuine
            // own `__proto__` data property — the case that matters.
            //
            // Such a key is harmless to read but replaces a prototype
            // once the value is merged into an ordinary object, so the
            // body is refused as it is parsed, before any accessor
            // returns it.
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    "{\"__proto__\": {\"polluted\": true}}",
            }));

            const refusal = await request.body.get("__proto__").catch((error: unknown) => error);

            expect(refusal).toBeInstanceOf(UnsafeInputKeyException);
            expect((refusal as UnsafeInputKeyException).code).toBe("unsafe_input_key");
            expect((refusal as UnsafeInputKeyException).keyName).toBe("__proto__");
            // The canary: an unrelated fresh object must NOT have
            // inherited a `polluted` property — i.e. no pollution
            // leaked onto Object.prototype.
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        });
    });

    describe("bracket-key expansion (form bodies)", () => {
        // The FORM-PATH integration of `BracketKeyExpander`. `buildFormView`
        // runs every parsed `FormData` through the request's armed expander, so
        // bracket-notation keys (`user[name]`, `tags[]`) become a nested object
        // / array view BEFORE any accessor sees them. These tests pin that
        // integration — that the form branch expands, that JSON does NOT, that
        // File parts survive expansion, that the post-expansion transform runner
        // walks the nested view, and that a structural-limit breach surfaces as
        // a 400 `MalformedInputException` on the body surface. The engine's own
        // key→shape grammar (sparse-index collapse, append cursors, malformed-key
        // verbatim handling, prototype neutralisation) is owned by the
        // `BracketKeyExpander` unit suite and is deliberately NOT re-tested here.

        // A custom request builder that arms a tiny-limit expander, so a
        // structural breach is reachable through the public `request.body`
        // surface. The default test expander (depth 16 / 1000 fields) never
        // trips on these small fixtures, so the limit must be lowered here.
        function urlencodedRequestWithExpander(body: string, expander: BracketKeyExpander): HttpRequest
        {
            return testRequest(
                new Request("https://voltis.test/items", {
                    method:  "POST",
                    headers: { "Content-Type": "application/x-www-form-urlencoded" },
                    body:    body,
                }),
                { inputExpander: expander }
            );
        }

        function multipartRequest(formData: FormData): HttpRequest
        {
            return testRequest(new Request("https://voltis.test/upload", {
                method: "POST",
                body:   formData,
            }));
        }

        // A trim runner over string leaves, built on the framework's own
        // StringLeafWalker exactly as the real `TrimStrings` transform is. Used
        // to prove the post-expansion runner walks the NESTED view: a leaf only
        // reachable after expansion (`user[name]` → `user.name`) is trimmed.
        const trimRunner: InputTransformRunner = (input: unknown): unknown =>
        {
            return StringLeafWalker.walk(input, (leaf) => leaf.trim());
        };

        test("urlencoded 'user[name]' / 'user[age]' keys expand into a nested object in the body view", async () => {
            // The flagship form-expansion case. Two bracket keys sharing the
            // `user` prefix collapse into a single nested object, so userland
            // reads `request.body` as structured data rather than flat
            // bracket-literal keys.
            const request = urlencodedRequest("user[name]=Ada&user[age]=30");

            const all = await request.body.all();

            expect(all).toEqual({ user: { name: "Ada", age: "30" } });
        });

        test("get('user') returns the whole nested object — the expanded container is addressable as one value", async () => {
            const request = urlencodedRequest("user[name]=Ada&user[age]=30");

            const user = await request.body.get("user");

            expect(user).toEqual({ name: "Ada", age: "30" });
        });

        test("get('user[name]') returns null — after expansion the literal bracket key no longer exists as a top-level key", async () => {
            // Pin the consequence of expansion: the raw `user[name]` is consumed
            // into the nested object, so a literal lookup for it must miss. A
            // regression that left the flat bracket key in place (expansion not
            // applied, or applied additively) would return "Ada" here and fail.
            const request = urlencodedRequest("user[name]=Ada");

            expect(await request.body.get("user[name]")).toBeNull();
        });

        test("repeated 'tags[]' keys expand into a real array, in submission order", async () => {
            // The array-append form. `tags[]` twice produces a genuine Array
            // (Array.isArray true), preserving the wire order x then y — opt-in
            // array semantics that the bare-repeated-key path (last-wins) does
            // not provide.
            const request = urlencodedRequest("tags[]=x&tags[]=y");

            const all = await request.body.all();

            expect(Array.isArray(all.tags)).toBe(true);
            expect(all.tags).toEqual(["x", "y"]);
        });

        test("the expanded form view is frozen at every depth — nested objects and arrays, not just the top level", async () => {
            // `Object.freeze` is shallow; the expanded form view is nested, so it
            // is deep-frozen. Pins that the nested container and the array are both
            // frozen — the parsed body is a true read-only snapshot — and that a
            // nested write on the shared, memoised view cannot silently corrupt it.
            const request = urlencodedRequest("user[name]=Ada&tags[]=x&tags[]=y");
            const view = await request.body.all();

            expect(Object.isFrozen(view)).toBe(true);
            expect(Object.isFrozen(view.user)).toBe(true);
            expect(Object.isFrozen(view.tags)).toBe(true);
            expect(() => { (view.user as Record<string, string>).name = "Mallory"; }).toThrow(TypeError);
        });

        test("multipart: a File part coexists with a nested string field — the File passes through expansion untouched while 'profile[bio]' nests", async () => {
            // The richer multipart path through the expander. A binary File part
            // is an opaque LEAF value: the expander threads it through unchanged
            // (still a File), while a sibling bracket key (`profile[bio]`) is
            // expanded into a nested object. Pins that expansion never walks INTO
            // or replaces a File.
            const formData = new FormData();
            formData.set("avatar", new File(["pixels"], "avatar.png", { type: "image/png" }));
            formData.set("profile[bio]", "hello world");
            const request = multipartRequest(formData);

            const avatar = await request.body.get("avatar");
            const profile = await request.body.get("profile");

            expect(avatar).toBeInstanceOf(File);
            if (avatar instanceof File)
            {
                expect(avatar.name).toBe("avatar.png");
                expect(avatar.type).toBe("image/png");
            }

            expect(profile).toEqual({ bio: "hello world" });
        });

        test("expand-THEN-transform: a runner trims a leaf only reachable AFTER expansion, proving it walks the nested view", async () => {
            // The ordering contract. `buildFormView` expands first, then applies
            // the armed input-transform runner over the (possibly nested) view.
            // The trimmed leaf lives at `user.name`, which exists ONLY after
            // expansion — so a passing trim here proves the runner recursed into
            // the EXPANDED structure, not the flat bracket-keyed form. A
            // regression that transformed before expansion (or only at the top
            // level) would leave the padding intact.
            const request = urlencodedRequest("user[name]=%20%20Ada%20%20");
            request.applyInputTransforms(trimRunner);

            const all = await request.body.all();

            expect(all).toEqual({ user: { name: "Ada" } });
        });

        test("expand-THEN-transform reaches an expanded ARRAY leaf too — each element is trimmed after the array is built", async () => {
            // Sister case to the nested-object ordering pin, on the array-append
            // form. The runner must walk into the expanded `tags` array and trim
            // each element — coverage the flat-form transform integration cannot
            // reach because it never builds an array.
            const request = urlencodedRequest("tags[]=%20x%20&tags[]=%20y%20");
            request.applyInputTransforms(trimRunner);

            const all = await request.body.all();

            expect(all.tags).toEqual(["x", "y"]);
        });

        test("JSON bodies are NOT bracket-expanded — a literal 'user[name]' JSON key keeps its bracket spelling", async () => {
            // The expansion is form-only. A JSON document is already structured,
            // so the body view copies its own keys verbatim — a key that happens
            // to LOOK like bracket notation stays a flat literal key. Pins that
            // `buildJsonView` never routes through the expander.
            const request = jsonRequest({ "user[name]": "x" });

            const all = await request.body.all();

            expect(all).toEqual({ "user[name]": "x" });
            expect(await request.body.get("user[name]")).toBe("x");
            // And the expansion that the form path WOULD produce is absent.
            expect(await request.body.get("user")).toBeNull();
        });

        test("a maxDepth breach surfaces as a 400 MalformedInputException on the body surface — pinned by class, status, code and surface word", async () => {
            // The structural denial-of-service guard, reached through the public
            // body accessor. With maxDepth 2, the 3-segment key `a[b][c]`
            // (a=1, a[b]=2, a[b][c]=3) trips the engine's depth limit, and the
            // form path wraps the `KeyExpansionError` into a 400 naming the body
            // surface. Asserting the class AND the code AND the surface word pins
            // THIS path — not an incidental parse failure or the maxFields path.
            const request = urlencodedRequestWithExpander("a[b][c]=x", new BracketKeyExpander({ maxDepth: 2 }));

            let caught: unknown = null;
            try
            {
                await request.body.all();
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedInputException);
            if (caught instanceof MalformedInputException)
            {
                expect(caught.statusCode).toBe(400);
                expect(caught.code).toBe("malformed_input");
                expect(caught.message).toContain("body");
                // The depth message from the engine is preserved through the wrap.
                expect(caught.message).toContain("exceeding the maximum");
            }
        });

        test("a maxFields breach surfaces as a 400 MalformedInputException on the body surface — distinct from the depth path", async () => {
            // The second structural guard. With maxFields 2, a form carrying
            // three entries trips the field-count limit (counted per consumed
            // entry, not per output node). The wrap names the body surface and
            // carries the field-count message — asserting that phrase pins the
            // maxFields path specifically, so it cannot pass by accidentally
            // tripping the depth limit instead.
            const request = urlencodedRequestWithExpander("a=1&b=2&c=3", new BracketKeyExpander({ maxFields: 2 }));

            let caught: unknown = null;
            try
            {
                await request.body.all();
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedInputException);
            if (caught instanceof MalformedInputException)
            {
                expect(caught.statusCode).toBe(400);
                expect(caught.code).toBe("malformed_input");
                expect(caught.message).toContain("body");
                expect(caught.message).toContain("more than the maximum");
            }
        });
    });

    describe("the streamed-mode guard on the body view", () =>
    {
        test("any view accessor refuses after bodyStream() with RequestBodyAlreadyStreamedError naming the view build", async () =>
        {
            const request = jsonRequest({ name: "claimed" });
            request.bodyStream();

            let caught: unknown = null;
            try
            {
                await request.body.get("name");
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(RequestBodyAlreadyStreamedError);
            expect((caught as RequestBodyAlreadyStreamedError).message).toContain("build the request body view");
        });

        test("even a bodiless request's view refuses after bodyStream() — the empty-view early-return honours the mode contract", async () =>
        {
            // Without the guard on buildView's bodiless branch, body.all()
            // would quietly hand back an empty view on a request whose body
            // was claimed by the stream — indistinguishable from a genuinely
            // empty body, which is exactly the silent outcome the one-shot
            // contract exists to prevent.
            const request = bodylessRequest();
            request.bodyStream();

            let caught: unknown = null;
            try
            {
                await request.body.all();
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(RequestBodyAlreadyStreamedError);
        });

        test("the view-guard rejection memoises — a second view accessor rethrows the same typed error rather than rebuilding", async () =>
        {
            const request = jsonRequest({ name: "claimed" });
            request.bodyStream();

            const first = await request.body.all().catch(function(error: unknown) { return error; });
            const second = await request.body.has("name").catch(function(error: unknown) { return error; });

            expect(first).toBeInstanceOf(RequestBodyAlreadyStreamedError);
            expect(second).toBe(first);
        });
    });
});
