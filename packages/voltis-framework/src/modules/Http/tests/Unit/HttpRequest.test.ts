import { testRequest, testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { describe, expect, test } from "bun:test";

// The streamed body's disconnect path logs at debug level, so a default
// logger must exist — the same bootstrap createTestHttpKernel performs for
// the kernel's error path. Production reaches the logger via Application's
// constructor.
ensureTestLoggerBootstrapped();

import { InvalidHttpDateError } from "voltis/datetime";
import { AcceptHeader } from "@voltis/modules/Http/Headers/AcceptHeader";
import { BodyInputs } from "@voltis/modules/Http/Inputs/BodyInputs";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { TrustedHostNotConfiguredError } from "@voltis/modules/Http/TrustedProxy/Errors/TrustedHostNotConfiguredError";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { MalformedInputException } from "@voltis/modules/Http/Exceptions/MalformedInputException";
import { NonCloneableTransformResultError } from "@voltis/modules/Http/Inputs/Transforms/Errors/NonCloneableTransformResultError";
import { ConvertEmptyStringsToNull } from "@voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";
import { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";
import { UnsupportedMediaTypeException } from "@voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";
import { RequestBodyAlreadyBufferedError } from "@voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyBufferedError";
import { RequestBodyAlreadyStreamedError } from "@voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyStreamedError";
import { QueryInputs } from "@voltis/modules/Http/Inputs/QueryInputs";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { v } from "@voltis/modules/Validation/Helpers/v";
import type { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";

class EchoTitleRequest extends RequestValidation
{
    public override schema(): SchemaValidator<{ title: ReturnType<typeof v.string> }>
    {
        return v.schema({
            title: v.string().required().min(2),
        });
    }
}

// A typical HTML registration form: a text field, a numeric field, and a
// checkbox — the wire sends all three as strings, the schema wants real types.
class RegisterUserRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            name: v.string().required().min(2),
            age: v.number().integer().min(18),
            subscribed: v.boolean(),
        });
    }
}

// Bracket-notation coverage: a nested object, an array of scalars, and an
// array of objects — the shapes bracket-key expansion produces.
class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            event: v.schema({
                title: v.string().required(),
                capacity: v.number().integer(),
            }),
            tags: v.array(v.string()),
            attendees: v.array({ age: v.number().integer() }),
        });
    }
}

/**
 * A field that takes a multipart `File` part as it arrives. The
 * framework has no file field until file-upload validation ships
 * (`v.file()` throws), so the multipart case declares its own.
 */
class FilePartField extends FieldValidator<File>
{
    protected override checkType(value: unknown): string | null
    {
        if (value instanceof File)
        {
            return null;
        }

        return "The :attribute field must be a file.";
    }

    protected override cloneEmpty(): FilePartField
    {
        return new FilePartField();
    }
}

// Multipart coverage: a text field beside a File part.
class AvatarUploadRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required().min(2),
            avatar: new FilePartField(),
        });
    }
}

// Nullable-field coverage for the transform-before-coercion ordering pin.
class ProfileRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            name: v.string().required(),
            nickname: v.string().nullable(),
        });
    }
}

// Counts schema() invocations for the one-build-per-validate() pin.
class BuildCountingRequest extends RequestValidation
{
    private static buildCount: number = 0;

    // Consume-style read: returns the recorded count and clears it, so the
    // test starts clean regardless of ordering.
    public static consumeBuildCount(): number
    {
        const count = BuildCountingRequest.buildCount;
        BuildCountingRequest.buildCount = 0;
        return count;
    }

    public override schema()
    {
        BuildCountingRequest.buildCount += 1;
        return v.schema({ age: v.number().integer() });
    }
}

function jsonRequest(body: string, contentType: string | null = "application/json"): HttpRequest
{
    const headers: Record<string, string> = {};
    if (contentType !== null)
    {
        headers["Content-Type"] = contentType;
    }
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: headers,
        body:    body,
    }));
}

function formPostRequest(body: string, contentType: string = "application/x-www-form-urlencoded"): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": contentType },
        body:    body,
    }));
}

function multipartPostRequest(formData: FormData): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method: "POST",
        body:   formData,
    }));
}

describe("HttpRequest", () => {
    describe("rawIp getter", () => {
        test("returns null when no remote IP is supplied at construction (default test scenario)", () => {
            // Tests typically build requests without a real socket — the IP
            // must be `null`, not undefined or an empty string. Callers that
            // include the IP in log output rely on `null` to skip the field.
            const request = testRequest(new Request("https://voltis.test/users"));

            expect(request.rawIp).toBeNull();
        });

        test("returns the explicit remote IP when one is supplied via fromBunRequest", () => {
            // Production sets the IP at the server level via
            // `server.requestIP(request).address` — verify the value flows
            // through without modification.
            const request = testRequest(
                new Request("https://voltis.test/users"),
                { remoteIp: "203.0.113.42" }
            );

            expect(request.rawIp).toBe("203.0.113.42");
        });

        test("returns the IPv6 address verbatim — rawIp is the raw socket string, not normalised", () => {
            // rawIp is the address exactly as the server reported it; we do
            // not coerce, lowercase, or strip brackets here (clientIp() is the
            // normalised, proxy-aware counterpart).
            const request = testRequest(
                new Request("https://voltis.test/x"),
                { remoteIp: "2001:db8::1" }
            );

            expect(request.rawIp).toBe("2001:db8::1");
        });

        test("Context.create threads the remote IP through to request.rawIp", () => {
            // The HttpServer hands the IP to Context.create, which constructs
            // the HttpRequest. This integration check confirms the chain is
            // intact without spinning up a real Bun server.
            const context = testContext(new Request("https://voltis.test/orders"), { remoteIp: "198.51.100.7" });

            expect(context.request.rawIp).toBe("198.51.100.7");
        });

        test("Context.create defaults the remote IP to null when omitted", () => {
            const context = testContext(new Request("https://voltis.test/orders"));

            expect(context.request.rawIp).toBeNull();
        });

        test("Context.create accepts an explicit null remoteIp without altering behaviour", () => {
            const context = testContext(new Request("https://voltis.test/orders"), { remoteIp: null });

            expect(context.request.rawIp).toBeNull();
        });
    });

    describe("proxy-aware accessors (clientIp / clientIps / scheme / secure / host)", () => {
        // A resolver that trusts the 10.0.0.0/8 range — as a load balancer
        // on a private subnet would be configured. The full resolution
        // matrix lives in ForwardedHeaderResolver.test.ts; these cases prove
        // the threading is intact end-to-end through HttpRequest.
        function trustingResolver(): ForwardedHeaderResolver
        {
            return new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" })
            );
        }

        test("clientIp resolves the real client from X-Forwarded-For when the peer is a trusted proxy", () => {
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-For": "203.0.113.9, 10.0.0.99" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: trustingResolver() }
            );

            expect(request.clientIp()).toBe("203.0.113.9");
            expect(request.clientIps()).toEqual(["203.0.113.9"]);
        });

        test("a spoofed X-Forwarded-For from an untrusted peer is ignored — clientIp is the socket peer (bypass canary)", () => {
            // An attacker connecting directly (untrusted peer) must not be
            // able to forge their client IP via X-Forwarded-For.
            const request = testRequest(
                new Request("http://8.8.8.8/users", {
                    headers: { "X-Forwarded-For": "1.2.3.4" },
                }),
                { remoteIp: "8.8.8.8", scheme: HttpScheme.Http, trustedProxyResolver: trustingResolver() }
            );

            expect(request.clientIp()).toBe("8.8.8.8");
        });

        test("scheme and secure honour a trusted X-Forwarded-Proto (TLS terminated at the proxy)", () => {
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Proto": "https" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: trustingResolver() }
            );

            expect(request.scheme()).toBe("https");
            expect(request.secure()).toBe(true);
        });

        test("host honours a trusted X-Forwarded-Host with the port stripped", () => {
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "api.example.com:8443" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: trustingResolver() }
            );

            expect(request.host()).toBe("api.example.com");
        });

        test("with no resolver supplied (direct test construction) clientIp equals the peer and scheme comes from the URL", () => {
            const request = testRequest(
                new Request("https://voltis.test/users"),
                { remoteIp: "198.51.100.7" }
            );

            expect(request.clientIp()).toBe("198.51.100.7");
            expect(request.scheme()).toBe("https");
            expect(request.secure()).toBe(true);
        });
    });

    describe("validate() body parsing", () => {
        // Regression guard: a malformed body under an acceptable Content-Type
        // must surface as `MalformedBodyException` (HTTP 400), never as a raw
        // `SyntaxError` that escapes the validation pipeline and lands in
        // `DefaultExceptionHandler` as an unclaimed 500. `validate()`
        // pre-checks the Content-Type — JSON-family media types take the
        // JSON path, the two form encodings take the form path (with
        // schema-guided string coercion), and anything else is refused with
        // a 415 before the body is read.

        test("a well-formed JSON body with the correct Content-Type validates successfully", async () => {
            const request = jsonRequest(JSON.stringify({ title: "Standup" }));

            const validated = await request.validate(EchoTitleRequest);

            expect(validated).toEqual({ title: "Standup" });
        });

        test("a malformed JSON body raises MalformedBodyException with status 400 and the SyntaxError preserved as cause", async () => {
            // Regression guard: a malformed JSON body surfaces as
            // `MalformedBodyException` — HTTP 400, `code: 'malformed_body'`,
            // with the original parser error preserved on `cause` for
            // diagnostics — rather than a raw `SyntaxError` escaping as a 500.
            const request = jsonRequest("{ this is not json");

            let caught: unknown = null;
            try
            {
                await request.validate(EchoTitleRequest);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedBodyException);
            if (caught instanceof MalformedBodyException)
            {
                expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                expect(caught.code).toBe("malformed_body");
                expect(caught.cause).toBeDefined();
            }
        });

        test("an empty body with a JSON Content-Type surfaces as MalformedBodyException via the invalid-body path, not a 500 and not the Content-Type guard", async () => {
            // `HttpRequestBody.parseJson` throws for an empty body because
            // an empty string is not a valid JSON document. That throw is
            // routed through the same `MalformedBodyException` path rather
            // than escaping as a 500. The Content-Type here is a valid
            // `application/json`, so the rejection must come from the
            // invalid-body branch (path B), NOT the Content-Type guard
            // (path A): pinning the invalid-body wording keeps the two
            // MalformedBodyException reasons tellable apart.
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "application/json", "Content-Length": "0" },
                // Bun's Request constructor treats an empty string body
                // the same as no body; we therefore force `hasBody` to be
                // true by sending whitespace only, which still fails JSON
                // parsing for the same reason.
                body:    " ",
            }));

            let caught: unknown = null;
            try
            {
                await request.validate(EchoTitleRequest);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedBodyException);
            if (caught instanceof MalformedBodyException)
            {
                expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                expect(caught.message).toContain("not valid JSON");
                expect(caught.message).not.toContain("Expected request body to be JSON");
            }
        });

        test("an unsupported Content-Type (text/plain) raises UnsupportedMediaTypeException (415) before the body is parsed", async () => {
            // The Content-Type guard: JSON and the two form encodings are
            // consumed; anything else is a media-type refusal per RFC 9110
            // §15.5.16 — the body is never read, the status is 415 (not the
            // malformed-content 400), and the message and `mediaType`
            // property both name the rejected type so the client knows to
            // fix the header, not the payload.
            const request = jsonRequest("just some text", "text/plain");

            let caught: unknown = null;
            try
            {
                await request.validate(EchoTitleRequest);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
            if (caught instanceof UnsupportedMediaTypeException)
            {
                expect(caught.statusCode).toBe(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
                expect(caught.code).toBe("unsupported_media_type");
                expect(caught.mediaType).toBe("text/plain");
                expect(caught.message).toContain("Expected request body to be JSON or form data");
                expect(caught.message).toContain("text/plain");
                // The guard fires before the body is read, so the
                // invalid-body wording must NOT appear.
                expect(caught.message).not.toContain("not valid JSON");
            }
        });

        test("an application/x-www-form-urlencoded body validates like a JSON body — wire strings coerce to the schema's number / boolean types", async () => {
            // The core promise of the form-aware validate() path: an HTML
            // form posts strings (`age=30`, checkbox `subscribed=on`), the
            // schema declares real types, and the schema-guided coercion
            // bridges the wire format — no prepare() boilerplate. Coercion
            // is proven (not incidental) because the same schema rejects the
            // string "30" when it arrives via JSON — see the JSON-asymmetry
            // pin below.
            const request = formPostRequest("name=Ada&age=30&subscribed=on");

            const validated = await request.validate(RegisterUserRequest);

            expect(validated).toEqual({ name: "Ada", age: 30, subscribed: true });
        });

        test("a multipart/form-data body validates like a JSON body — fields validate and File parts reach the schema as the same instance", async () => {
            const avatar = new File(["avatar-bytes"], "avatar.png", { type: "image/png" });
            const formData = new FormData();
            formData.append("title", "Standup");
            formData.append("avatar", avatar);
            const request = multipartPostRequest(formData);

            const view = await request.body.all();
            const validated = await request.validate(AvatarUploadRequest);

            expect(validated.title).toBe("Standup");
            // Reference identity, not just equality: the validation snapshot
            // carries File parts by reference (they are never cloned), so
            // the handler receives the exact object the body view holds.
            expect(view.avatar).toBeInstanceOf(File);
            expect(validated.avatar).toBe(view.avatar as File);
        });

        test("bracket-notation form fields validate against nested object / array schemas — expansion supplies structure, coercion supplies types", async () => {
            const request = formPostRequest(
                "event[title]=Launch&event[capacity]=100&tags[]=alpha&tags[]=beta" +
                "&attendees[0][age]=30&attendees[1][age]=41"
            );

            const validated = await request.validate(CreateEventRequest);

            expect(validated).toEqual({
                event: { title: "Launch", capacity: 100 },
                tags: ["alpha", "beta"],
                attendees: [{ age: 30 }, { age: 41 }],
            });
        });

        test("a JSON body's fields the schema does not declare are left out of what validate() hands back, so none of them reaches a row spread from it", async () => {
            // The mass-assignment guard at its first step: a client can send
            // any field a table might hold, and only the schema's come back.
            const request = jsonRequest(JSON.stringify({
                title: "Standup",
                isAdmin: true,
                id: 999,
                version: 7,
                createdAt: "1999-01-01T00:00:00Z",
                deletedAt: null,
            }));

            const validated = await request.validate(EchoTitleRequest);

            expect(validated).toEqual({ title: "Standup" });
        });

        test("a form body's undeclared fields are left out at every depth: at the top, inside a nested object, and inside each item of an array", async () => {
            const request = formPostRequest(
                "event[title]=Launch&event[capacity]=100&event[ownerId]=7&tags[]=alpha" +
                "&attendees[0][age]=30&attendees[0][role]=admin&isAdmin=1"
            );

            const validated = await request.validate(CreateEventRequest);

            expect(validated).toEqual({
                event: { title: "Launch", capacity: 100 },
                tags: ["alpha"],
                attendees: [{ age: 30 }],
            });
        });

        test("an unparseable numeric form value is rejected with the number field's real error — coercion never repairs invalid input", async () => {
            // The non-fixing contract end to end: "abc" cannot coerce, so it
            // reaches the schema as the raw string and the rejection is the
            // NumberField type error — never a coercion-layer error and
            // never a silently substituted default.
            const request = formPostRequest("name=Ada&age=abc&subscribed=on");

            let caught: unknown = null;
            try
            {
                await request.validate(RegisterUserRequest);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(ValidationException);
            if (caught instanceof ValidationException)
            {
                expect(caught.errors["age"]).toEqual(["The age field must be a number."]);
            }
        });

        test("JSON bodies are never coerced — a JSON string \"30\" for a number field is still a 422 type error", async () => {
            // The deliberate asymmetry pin: JSON carries real types on the
            // wire, so a string where the schema wants a number is a client
            // bug the validator must surface. Only the two form encodings —
            // whose wire format is all-strings — get schema-guided coercion.
            const request = jsonRequest(JSON.stringify({ name: "Ada", age: "30", subscribed: true }));

            await expect(request.validate(RegisterUserRequest)).rejects.toBeInstanceOf(ValidationException);
        });

        test("a charset parameter on the form Content-Type does not change the dispatch — the base media type picks the form path", async () => {
            const request = formPostRequest("name=Ada&age=30&subscribed=on", "application/x-www-form-urlencoded; charset=UTF-8");

            const validated = await request.validate(RegisterUserRequest);

            expect(validated.age).toBe(30);
        });

        test("input transforms run before the schema sees a form body — an empty field converted to null reaches a nullable schema field as null", async () => {
            // Ordering pin for the form path: expand → transform → coerce →
            // validate. The real ConvertEmptyStringsToNull turns the empty
            // wire string into null BEFORE the schema-guided walk, so a
            // .nullable() field accepts what the browser sent as `nickname=`.
            const convert = new ConvertEmptyStringsToNull();
            const request = formPostRequest("name=Ada&nickname=");
            request.applyInputTransforms((input) => convert.apply(input));

            const validated = await request.validate(ProfileRequest);

            expect(validated).toEqual({ name: "Ada", nickname: null });
        });

        test("a form-body validate() builds the request schema exactly once — coercion and validation share one SchemaValidator tree", async () => {
            // The form path needs the schema twice (once to guide the
            // coercion walk, once to run validation); `resolveSchema()`
            // memoises it per request instance. A build-per-consumer
            // regression would double the per-request schema work and let
            // coercion be guided by a different tree than the one that
            // validates.
            const request = formPostRequest("age=30");

            const validated = await request.validate(BuildCountingRequest);

            expect(validated.age).toBe(30);
            expect(BuildCountingRequest.consumeBuildCount()).toBe(1);
        });

        test("a Content-Type with a `+json` structured suffix is accepted (RFC 6839)", async () => {
            // JSON-API, JSON-LD, HAL and other JSON-family media types all
            // carry a `+json` suffix. The guard must accept these as
            // first-class JSON content types so the framework plays
            // nicely with hypermedia APIs.
            const request = jsonRequest(JSON.stringify({ title: "Standup" }), "application/vnd.api+json");

            const validated = await request.validate(EchoTitleRequest);

            expect(validated).toEqual({ title: "Standup" });
        });

        test("a charset parameter on the Content-Type does not change the guard's decision", async () => {
            // `application/json; charset=utf-8` is the most common
            // production Content-Type — the guard must recognise the base
            // media type and ignore the parameter section.
            const request = jsonRequest(JSON.stringify({ title: "Standup" }), "application/json; charset=utf-8");

            const validated = await request.validate(EchoTitleRequest);

            expect(validated).toEqual({ title: "Standup" });
        });

        test("a missing Content-Type is permitted and the body is parsed as JSON for backward compatibility", async () => {
            // A great many simple clients (curl with `--data`, ad-hoc
            // fetch calls) omit the header. Rejecting them outright would
            // be too aggressive — we permit it and rely on the JSON
            // parser to fail if the body genuinely isn't JSON. This
            // preserves pragmatic compatibility while still failing loud
            // on malformed input.
            const request = jsonRequest(JSON.stringify({ title: "Standup" }), null);

            const validated = await request.validate(EchoTitleRequest);

            expect(validated).toEqual({ title: "Standup" });
        });

        test("a body-less request (e.g. GET) skips the JSON parse entirely and feeds an empty object to the schema", async () => {
            // The empty-body branch — the previous behaviour we don't
            // want to regress. `hasBody === false` means no Content-Type
            // guard runs and no `json()` call is made. A schema that
            // requires fields will then surface a normal
            // ValidationException (422), not a MalformedBodyException.
            const request = testRequest(new Request("https://voltis.test/items", { method: "GET" }));

            await expect(request.validate(EchoTitleRequest)).rejects.toBeInstanceOf(ValidationException);
        });

        test("a valid JSON body that fails the schema still produces ValidationException (422), not MalformedBodyException (400)", async () => {
            // The two exception classes must not bleed into each other.
            // Parseable JSON whose contents fail validation is the
            // canonical 422 case — MalformedBodyException must only fire
            // when the body itself cannot be parsed.
            const request = jsonRequest(JSON.stringify({ title: "x" }));  // fails min(2)

            await expect(request.validate(EchoTitleRequest)).rejects.toBeInstanceOf(ValidationException);
        });

        test("the schema validates the post-transform body — the mutable snapshot is taken after the input-transform runner has run", async () => {
            // Pins the ordering contract of validate()'s body snapshot:
            // transform → freeze → clone. The schema must see what every
            // other body reader sees (the transformed value), never the
            // pre-transform wire value.
            const request = jsonRequest(JSON.stringify({ title: "standup" }));
            request.applyInputTransforms((input) => {
                const record = input as Record<string, unknown>;
                return { ...record, title: String(record.title).toUpperCase() };
            });

            const validated = await request.validate(EchoTitleRequest);

            expect(validated).toEqual({ title: "STANDUP" });
        });

        test("a transform that returns a non-cloneable value fails validate() as NonCloneableTransformResultError — never a bare DataCloneError 500", async () => {
            // Regression: the snapshot handed to `prepare()` is
            // `structuredClone`d from the POST-transform body. `JSON.parse`
            // output is always cloneable, so only a transform returning a
            // non-data value (a function, symbol, promise, or stream) can
            // make the clone throw. That contract violation must surface as
            // the named framework error pointing at the transform layer —
            // with the original clone failure preserved on `cause` — rather
            // than a raw `DataCloneError` escaping from framework internals.
            const request = jsonRequest(JSON.stringify({ title: "Standup" }));
            request.applyInputTransforms((input) => {
                return {
                    ...(input as Record<string, unknown>),
                    poison: function(): string { return "boom"; },
                };
            });

            let caught: unknown = null;
            try
            {
                await request.validate(EchoTitleRequest);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(NonCloneableTransformResultError);
            if (caught instanceof NonCloneableTransformResultError)
            {
                expect(caught.code).toBe("http-non-cloneable-transform-result");
                expect(caught.message).toContain("input transform");
                expect(caught.message).toContain("structured-cloned");
                expect(caught.cause).toBeDefined();
            }
        });
    });

    describe("json() — raw whole-body JSON accessor", () => {
        // `request.json()` is the raw accessor: unlike validate(), it
        // enforces no Content-Type contract — calling it is the caller's
        // assertion that the body is JSON. What it shares with the
        // validate() path is the body layer's typed failure contract:
        // empty and unparseable bodies surface as MalformedBodyException
        // (400), never as an untyped throw on the default 500 path.

        test("Regression: malformed JSON surfaces as MalformedBodyException (400), not an untyped SyntaxError escaping to a 500", async () => {
            // The direct-accessor counterpart of the validate() regression
            // above. A bare JSON.parse SyntaxError escaping request.json()
            // lands in DefaultExceptionHandler as an unclaimed exception →
            // 500, hiding a clear client error. The typed 400 comes from
            // the body layer, so the raw accessor and the validate() path
            // reject identically.
            const request = jsonRequest("{ this is not json");

            let caught: unknown = null;
            try
            {
                await request.json();
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedBodyException);
            if (caught instanceof MalformedBodyException)
            {
                expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                expect(caught.code).toBe("malformed_body");
                expect(caught.message).toContain("not valid JSON");
                expect(caught.cause).toBeInstanceOf(SyntaxError);
            }
        });

        test("no Content-Type contract: a JSON document declared as text/plain still parses — the caller's assertion wins", async () => {
            // The deliberate asymmetry with validate(): webhook providers
            // and legacy clients send JSON under text/plain and friends,
            // and a handler calling json() explicitly has claimed the body
            // is JSON. The Content-Type contract belongs to the type-aware
            // layers (validate(), request.body); the raw accessor parses
            // what is there and relies on the parse itself to fail loud.
            const request = jsonRequest(JSON.stringify({ title: "Standup" }), "text/plain");

            const parsed = await request.json<{ title: string }>();

            expect(parsed).toEqual({ title: "Standup" });
        });

        test("a body-less request rejects with the empty-body MalformedBodyException, not the invalid-JSON wrap", async () => {
            // The empty-body guard and the JSON.parse wrap are different
            // rejection reasons sharing one exception class — a client that
            // sent nothing should be told the body is empty, not that it
            // sent invalid JSON.
            const request = testRequest(new Request("https://voltis.test/items", { method: "POST" }));

            let caught: unknown = null;
            try
            {
                await request.json();
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedBodyException);
            if (caught instanceof MalformedBodyException)
            {
                expect(caught.message).toContain("the body is empty");
                expect(caught.message).not.toContain("not valid JSON");
            }
        });
    });

    describe("tryJson() — Result-returning counterpart to json()", () => {
        // Mirrors the tryDateHeader convention: the Result captures exactly
        // the failure that is part of the accessor's normal vocabulary (a
        // body that cannot be parsed as JSON) so a handler can branch
        // inline, while anything that is NOT a parse failure keeps
        // unwinding to the exception pipeline.

        test("returns Result.ok with the parsed body for well-formed JSON", async () => {
            const request = jsonRequest(JSON.stringify({ title: "Standup" }));

            const result = await request.tryJson<{ title: string }>();

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toEqual({ title: "Standup" });
            }
        });

        test("returns Result.error(MalformedBodyException) for a malformed body — the same typed error json() throws", async () => {
            const request = jsonRequest("{ this is not json");

            const result = await request.tryJson();

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(MalformedBodyException);
                expect(result.error.statusCode).toBe(HttpStatus.BAD_REQUEST);
                expect(result.error.cause).toBeInstanceOf(SyntaxError);
            }
        });

        test("returns Result.error for an empty body too — the empty-body reason is part of the malformed-body vocabulary", async () => {
            const request = testRequest(new Request("https://voltis.test/items", { method: "POST" }));

            const result = await request.tryJson();

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error.message).toContain("the body is empty");
            }
        });

        test("unwrap() on the error case rethrows the held MalformedBodyException into the exception pipeline", async () => {
            // The documented Result bridge: a caller that decides not to
            // branch collapses back to the throwing path on one line, and
            // the held exception flows through handler dispatch unchanged.
            const request = jsonRequest("{ this is not json");

            const result = await request.tryJson();

            expect(() => result.unwrap()).toThrow(MalformedBodyException);
        });

        test("Regression: the body-size cap's PayloadTooLargeException is NOT captured into the Result — security limits keep unwinding", async () => {
            // tryJson captures only the malformed-body failure. If it caught
            // everything, a Result-branching handler would silently swallow
            // the 413 cap as "malformed input" and over-limit clients would
            // see whatever the handler's malformed-body branch returns. The
            // cap must keep unwinding to the exception pipeline exactly as
            // it does for json().
            const request = jsonRequest(JSON.stringify({ note: "x".repeat(64) }));
            request.applyBodyLimit(8);

            let caught: unknown = null;
            try
            {
                await request.tryJson();
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(PayloadTooLargeException);
        });
    });

    describe("tryDateHeader — RFC 7231 §7.1.1.1 HTTP-date header reading", () => {
        // Three outcomes encoded in one Result:
        //  - Result.ok(null)     → header absent
        //  - Result.ok(Instant)  → header parsed cleanly
        //  - Result.error(...)   → header present but malformed
        //
        // Distinguishing "not sent" from "sent but malformed" is the
        // whole point of returning Result instead of `Instant | null`.
        // RFC 7232 cache-conditional middleware (If-Modified-Since,
        // If-Unmodified-Since) treats the two cases very differently;
        // the framework must not collapse them.

        function requestWithHeader(name: string, value: string | null): HttpRequest
        {
            const headers: Record<string, string> = {};
            if (value !== null)
            {
                headers[name] = value;
            }
            return testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: headers,
            }));
        }

        test("returns Result.ok(null) when the header is absent", () => {
            // Most requests do not carry an If-Modified-Since header.
            // Conditional-cache middleware must be able to detect that
            // case without conflating it with parse failure.
            const request = requestWithHeader("If-Modified-Since", null);

            const result = request.tryDateHeader("If-Modified-Since");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBeNull();
            }
        });

        test("returns Result.ok(Instant) on the canonical RFC 7231 IMF-fixdate example", () => {
            const request = requestWithHeader("Date", "Sun, 06 Nov 1994 08:49:37 GMT");

            const result = request.tryDateHeader("Date");

            expect(result.isOk()).toBe(true);
            if (result.isOk() && result.value !== null)
            {
                expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
            }
        });

        test("returns Result.error(InvalidHttpDateError) when the header value is malformed", () => {
            // Caller-supplied headers reach this method directly —
            // peers send malformed values constantly (typos, wrong
            // tzdb names, broken cache implementations). Mapping the
            // parse failure to InvalidHttpDateError lets middleware
            // translate to 400 Bad Request rather than the framework
            // default 500.
            const request = requestWithHeader("If-Modified-Since", "definitely not a date");

            const result = request.tryDateHeader("If-Modified-Since");

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(InvalidHttpDateError);
            }
        });

        test("returns Result.error on a calendar-invalid date even though the regex matched", () => {
            // The strict-validation contract from HttpDateParser must
            // flow through unchanged at this seam — a peer cannot
            // launder a different instant through the parser by
            // overflowing the day-of-month field.
            const request = requestWithHeader("If-Unmodified-Since", "Mon, 30 Feb 1994 08:49:37 GMT");

            const result = request.tryDateHeader("If-Unmodified-Since");

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(InvalidHttpDateError);
            }
        });

        test("header name lookup is case-insensitive (per Headers.get semantics)", () => {
            // The underlying Headers API is case-insensitive; pinning
            // it here documents that `tryDateHeader("date")` and
            // `tryDateHeader("Date")` behave identically so callers
            // can use whichever casing reads best at the call site.
            const request = requestWithHeader("Date", "Sun, 06 Nov 1994 08:49:37 GMT");

            const lowerResult = request.tryDateHeader("date");
            const upperResult = request.tryDateHeader("DATE");

            expect(lowerResult.isOk()).toBe(true);
            expect(upperResult.isOk()).toBe(true);
        });

        test("a peer that sends the same date header twice resolves to Result.error, not silent first-wins", () => {
            // Pins the Fetch-spec behaviour the parser relies on: a
            // repeated date header reaches `Headers.get(name)` as the
            // comma-joined combination of both values, and the
            // joined string fails the parser's anchored regex (no
            // wire format permits an embedded comma between two full
            // dates). The framework therefore returns Result.error
            // rather than silently picking one of the values — which
            // would be the dangerous behaviour, because a peer could
            // otherwise smuggle a chosen value past a cache check
            // by sending it as the "winning" duplicate.
            //
            // Every Date-bearing header is declared singular by its
            // respective RFC, so this is the safety floor for a
            // misbehaving peer rather than a path real traffic
            // exercises. Pinning it here means a future change to
            // the parser regex (or a runtime upgrade that changed
            // `Headers.get` semantics) would surface here loudly.
            const headers = new Headers();
            headers.append("Date", "Sun, 06 Nov 1994 08:49:37 GMT");
            headers.append("Date", "Mon, 07 Nov 1994 08:49:37 GMT");
            const request = testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: headers,
            }));

            const result = request.tryDateHeader("Date");

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(InvalidHttpDateError);
            }
        });
    });

    describe("query getter — typed accessor wiring", () => {
        // The `query` getter returns a `QueryInputs` instance, not a raw
        // `URLSearchParams`. Pinning the contract here so a future refactor
        // that changed the return type — or returned a fresh instance per
        // call — would surface immediately.

        test("returns a QueryInputs instance, not a raw URLSearchParams", () => {
            const request = testRequest(new Request("https://voltis.test/users?q=hello"));

            expect(request.query).toBeInstanceOf(QueryInputs);
        });

        test("the QueryInputs instance is memoised — repeated accesses return the same object", () => {
            // Per-instance caching is a documented contract: the
            // accessor is constructed once on first access and
            // reused. A regression that started returning a fresh
            // instance per call would still pass functionally but
            // would lose identity, breaking any consumer that
            // cached the accessor reference.
            const request = testRequest(new Request("https://voltis.test/users?q=hello"));

            const first = request.query;
            const second = request.query;

            expect(first).toBe(second);
        });

        test("raw URLSearchParams remains reachable via request.url.searchParams (the escape hatch)", () => {
            // The deliberate non-removal: changing `request.query`
            // does NOT cut off raw access. Callers wanting the
            // underlying URLSearchParams use `request.url.searchParams`.
            const request = testRequest(new Request("https://voltis.test/users?q=hello&tag=a&tag=b"));

            const raw = request.url.searchParams;

            expect(raw).toBeInstanceOf(URLSearchParams);
            expect(raw.get("q")).toBe("hello");
            expect(raw.getAll("tag")).toEqual(["a", "b"]);
        });
    });

    describe("body getter — typed accessor wiring", () => {
        test("returns a BodyInputs instance", () => {
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    JSON.stringify({ x: 1 }),
            }));

            expect(request.body).toBeInstanceOf(BodyInputs);
        });

        test("the BodyInputs instance is memoised — repeated accesses return the same object", () => {
            // Same caching contract as `query`. Critical here
            // because `BodyInputs` holds the parsed-view promise;
            // a fresh instance per call would force re-parsing,
            // negating the cache and potentially throwing
            // stream-consumption errors on the second read.
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    JSON.stringify({ x: 1 }),
            }));

            const first = request.body;
            const second = request.body;

            expect(first).toBe(second);
        });

        test("the body getter works on a body-less request (returns BodyInputs that resolves to an empty view)", async () => {
            // Defensive pin: GET requests still expose `request.body`,
            // but every accessor on it resolves to empty/null
            // rather than throwing. Callers writing channel-
            // agnostic middleware (which may inspect bodies on
            // requests that don't carry one) rely on this.
            const request = testRequest(new Request("https://voltis.test/items", { method: "GET" }));

            expect(request.body).toBeInstanceOf(BodyInputs);
            expect(await request.body.all()).toEqual({});
        });
    });

    describe("paramAs / tryParamAs — typed route parameter coercion", () => {
        // The third input source. `paramAs` mirrors `query.as` and
        // `body.as` in semantics — same `v.*` vocabulary, same
        // ValidationException error shape — but lives directly on
        // `HttpRequest` rather than on a separate accessor object,
        // because wrapping `request.params` in a class would break
        // the typed-destructure pattern (`const { id } = request.params`)
        // that path inference gives users for free.

        function requestWithParams(params: Record<string, string>): HttpRequest
        {
            // Construct a request and inject matched-route params
            // directly via `setMatchedRoute`, the same path the
            // router uses after resolution. Avoids spinning up the
            // full kernel for what's really a unit test of the
            // accessor methods.
            const request = testRequest(new Request("https://voltis.test/users/42"));
            request.setMatchedRoute(HttpMethod.GET, "/users/:id", params, null);
            return request;
        }

        describe("happy paths", () => {
            test("coerces a numeric route param to a number", async () => {
                // The flagship case: `/users/42` exposes `id` as the
                // string `"42"`, the coercer converts it, the
                // validator accepts.
                const request = requestWithParams({ id: "42" });

                const id = await request.paramAs("id", v.number().integer());

                expect(id).toBe(42);
            });

            test("v.string() passes the raw param through unchanged", async () => {
                // The no-coercion path. A string-typed param
                // (`/books/:slug`) reaches the validator as a
                // string, which accepts it directly.
                const request = requestWithParams({ slug: "hello-world" });

                const slug = await request.paramAs("slug", v.string());

                expect(slug).toBe("hello-world");
            });

            test("v.enum([...]) validates a string param against the allowed set", async () => {
                // Route params are a natural fit for enum
                // validation — `/posts/:status` with a small set
                // of allowed values. The coercer doesn't apply
                // (EnumField isn't NumberField or BooleanField);
                // the validator handles the membership check.
                const request = requestWithParams({ status: "published" });

                const status = await request.paramAs("status", v.enum(["draft", "published"]));

                expect(status).toBe("published");
            });

            test("v.boolean() coerces a boolean route segment — paramAs shares the coercer with query/body", async () => {
                // A `/feature/:enabled` style route. The same closed
                // token set applies through the param path: "true"
                // coerces to the boolean true. Pins that `paramAs`
                // routes through `InputValueCoercer` like the query
                // and body accessors, rather than reimplementing
                // coercion.
                const request = requestWithParams({ enabled: "true" });

                const enabled = await request.paramAs("enabled", v.boolean());

                expect(enabled).toBe(true);
            });

            test("rule-pipeline validators apply after coercion (e.g. .positive() on a number param)", async () => {
                // Pin: chain methods on the validator (`.positive()`,
                // `.min(...)`, etc.) all run against the coerced
                // value. A naive implementation that only ran the
                // type check would miss the rule failures.
                const request = requestWithParams({ id: "42" });

                const id = await request.paramAs("id", v.number().integer().positive());

                expect(id).toBe(42);
            });

            test("a route param of 9007199254740991, the largest safe integer, is read as that number", async () => {
                const request = requestWithParams({ id: "9007199254740991" });

                const id = await request.paramAs("id", v.number().integer().positive());

                expect(id).toBe(Number.MAX_SAFE_INTEGER);
            });

            test("does not mutate request.params or affect request.param() — three access patterns coexist", async () => {
                // Critical isolation pin: the new typed accessor
                // must coexist with the typed-destructure pattern
                // and the raw `param(name)` lookup. Verifying all
                // three return the expected shapes after a
                // `paramAs` call.
                const request = requestWithParams({ id: "42", slug: "hello" });

                const id = await request.paramAs("id", v.number().integer());

                expect(id).toBe(42);
                expect(request.param("id")).toBe("42");
                expect(request.param("slug")).toBe("hello");
                expect((request.params as { id: string; slug: string }).id).toBe("42");
                expect((request.params as { id: string; slug: string }).slug).toBe("hello");
            });
        });

        describe("failure paths — pinned by error message", () => {
            test("non-numeric route param rejected by the NumberField type check, not by any later rule", async () => {
                // `/users/notanumber` — coercer can't parse, raw
                // string flows to validator, type check rejects
                // with the field-pathed "must be a number" message.
                const request = requestWithParams({ id: "notanumber" });

                let caught: unknown = null;
                try
                {
                    await request.paramAs("id", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.id!.join(" ")).toContain("must be a number");
                }
            });

            test("numeric param failing .positive() is rejected by the rule, with the rule's specific message", async () => {
                // The rule-pipeline pin for route params. Distinct
                // from the type-check failure above — `-5` IS a
                // number but fails `.positive()`, so the error
                // message must be the rule's message
                // ("Must be a positive number"), not the
                // type-check message.
                const request = requestWithParams({ id: "-5" });

                let caught: unknown = null;
                try
                {
                    await request.paramAs("id", v.number().integer().positive());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.id!.join(" ")).toContain("positive");
                }
            });

            test.each([
                ["9007199254740993 (parsed to its rounded neighbour 2^53)", "9007199254740993"],
                ["1e21 (parsed to an integer past the safe range)", "1e21"],
            ])("Regression: a route param of %s is refused by .integer() and never handed on as a number", async (_label, rawId) => {
                const request = requestWithParams({ id: rawId });

                let caught: unknown = null;
                try
                {
                    await request.paramAs("id", v.number().integer().positive());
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

            test("enum param outside the allowed set is rejected", async () => {
                const request = requestWithParams({ status: "archived" });

                let caught: unknown = null;
                try
                {
                    await request.paramAs("status", v.enum(["draft", "published"]));
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    // Pins that the rejection is the enum-membership check on
                    // `status` specifically — not some unrelated field — so a
                    // regression that dropped enum validation leaves no error
                    // under this key.
                    expect(caught.errors.status).toBeDefined();
                }
            });
        });

        describe("absent params", () => {
            test("absent param with a required validator throws ValidationException", async () => {
                // Route matching guarantees declared params will be
                // populated, but a controller that called
                // `paramAs('id', ...)` on a route that doesn't
                // declare `:id` would see an absent param. Pinning
                // the rejection rather than allowing silent
                // undefined to propagate.
                const request = requestWithParams({ otherId: "1" });

                let caught: unknown = null;
                try
                {
                    await request.paramAs("id", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.id!.join(" ")).toContain("required");
                }
            });

            test("absent param with an optional validator resolves to undefined", async () => {
                const request = requestWithParams({ otherId: "1" });

                const id = await request.paramAs("id", v.number().integer().optional());

                expect(id).toBeUndefined();
            });

            test("absent param with a .default() validator resolves to the default", async () => {
                // Consistency with query.as / body.as: a `.default()`
                // validator yields its default when the param is
                // absent. Route matching normally guarantees declared
                // params are present, but a controller reading a
                // param the route doesn't declare gets the default
                // rather than a thrown error.
                const request = requestWithParams({ otherId: "1" });

                const id = await request.paramAs("id", v.number().integer().default(99));

                expect(id).toBe(99);
            });
        });

        describe("tryParamAs — Result-flavoured counterpart", () => {
            test("returns Result.ok(value) on successful coercion + validation", async () => {
                const request = requestWithParams({ id: "42" });

                const result = await request.tryParamAs("id", v.number().integer());

                expect(result.isOk()).toBe(true);
                if (result.isOk())
                {
                    expect(result.value).toBe(42);
                }
            });

            test("returns Result.ok(null) for an absent param with an optional validator", async () => {
                // The collapsing convention from tryDateHeader:
                // absent / null collapse to `null` in the Ok slot
                // for the caller's branching convenience.
                const request = requestWithParams({ otherId: "1" });

                const result = await request.tryParamAs("id", v.number().integer().optional());

                expect(result.isOk()).toBe(true);
                if (result.isOk())
                {
                    expect(result.value).toBeNull();
                }
            });

            test("returns Result.error(ValidationException) on failure with the structured error map populated", async () => {
                const request = requestWithParams({ id: "notanumber" });

                const result = await request.tryParamAs("id", v.number().integer());

                expect(result.isError()).toBe(true);
                if (result.isError())
                {
                    expect(result.error).toBeInstanceOf(ValidationException);
                    expect(result.error.errors.id!.join(" ")).toContain("must be a number");
                }
            });

            test("Result.error.unwrap() throws the held ValidationException", async () => {
                // The bridge back to the throw path — same contract
                // as `tryAs` / `tryDateHeader`. Pinning here
                // because it's the mechanism that lets a caller
                // collapse a `tryParamAs` into a throwing call
                // when they decide the Result shape isn't useful.
                const request = requestWithParams({ id: "notanumber" });

                const result = await request.tryParamAs("id", v.number().integer());

                expect(result.isError()).toBe(true);
                if (result.isError())
                {
                    expect(() => result.unwrap()).toThrow(ValidationException);
                }
            });
        });
    });

    describe("acceptHeader() — parsed Accept accessor", () => {
        // `acceptHeader()` is the escape hatch to the full negotiation
        // engine. It must parse the raw `Accept` header once and cache
        // the resulting `AcceptHeader`, mirroring the per-instance
        // memoisation contract of `query` and `body`.

        function getRequestWithAccept(acceptHeaderValue: string | null): HttpRequest
        {
            const headers: Record<string, string> = {};
            if (acceptHeaderValue !== null)
            {
                headers["Accept"] = acceptHeaderValue;
            }
            return testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: headers,
            }));
        }

        test("returns an AcceptHeader instance", () => {
            const request = getRequestWithAccept("application/json");

            expect(request.acceptHeader()).toBeInstanceOf(AcceptHeader);
        });

        test("the AcceptHeader is memoised — repeated calls return the same instance", () => {
            // Per-instance caching is a documented contract: parsing the
            // header is non-trivial (tokenise, score specificity, sort by
            // quality) and must happen once per request. A regression that
            // re-parsed on every call would still be functionally correct
            // but would lose identity and silently repeat the parse cost on
            // every predicate (`accepts`, `wantsJson`, …) that delegates here.
            const request = getRequestWithAccept("application/json, text/html;q=0.9");

            const first = request.acceptHeader();
            const second = request.acceptHeader();

            expect(first).toBe(second);
        });

        test("an absent Accept header still yields a (cached) indifferent AcceptHeader", () => {
            // Absent Accept means "accept anything" (RFC 9110 §12.5.1) and is
            // modelled as an indifferent header. The accessor must still
            // return a real instance (never null) and still cache it, so the
            // predicates below behave identically whether or not the client
            // sent the header.
            const request = getRequestWithAccept(null);

            const accept = request.acceptHeader();

            expect(accept).toBeInstanceOf(AcceptHeader);
            expect(accept.isIndifferent).toBe(true);
            expect(request.acceptHeader()).toBe(accept);
        });
    });

    describe("accepts() / prefers() — delegation to the parsed Accept header", () => {
        // These two methods are thin pass-throughs to the parsed
        // `AcceptHeader`. The negotiation algorithm itself is covered
        // exhaustively in AcceptHeader's own suite; here we only pin that
        // `HttpRequest` forwards to it correctly (and through the cached
        // instance), not that the algorithm is right a second time.

        function getRequestWithAccept(acceptHeaderValue: string): HttpRequest
        {
            return testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: { "Accept": acceptHeaderValue },
            }));
        }

        test("accepts(type) returns true for a media type the client lists", () => {
            const request = getRequestWithAccept("application/json, text/html");

            expect(request.accepts("application/json")).toBe(true);
            expect(request.accepts("text/html")).toBe(true);
        });

        test("accepts(type) returns false for a media type the client does not list", () => {
            // A concrete, non-wildcard Accept that omits XML must reject XML —
            // pins that the delegation does not accidentally widen the set.
            const request = getRequestWithAccept("application/json");

            expect(request.accepts("application/xml")).toBe(false);
        });

        test("accepts(type) honours a structured `+json` suffix via the underlying header", () => {
            // The structured-suffix compatibility (`application/json` accepts
            // `application/vnd.api+json`) lives in AcceptHeader.matches; this
            // confirms the request-level method reaches it.
            const request = getRequestWithAccept("application/json");

            expect(request.accepts("application/vnd.api+json")).toBe(true);
        });

        test("prefers(offered) returns the offered type the client most prefers, in the caller's spelling", () => {
            // The client ranks JSON above HTML; offered in the opposite order.
            // `prefers` must return the client's most-preferred *of the offered
            // set*, spelled exactly as the caller wrote it.
            const request = getRequestWithAccept("application/json;q=1.0, text/html;q=0.5");

            expect(request.prefers(["text/html", "application/json"])).toBe("application/json");
        });

        test("prefers(offered) returns null when the client accepts none of the offered types", () => {
            // A client that only accepts JSON, offered only XML, must get null
            // — the signal a caller uses to emit 406 Not Acceptable.
            const request = getRequestWithAccept("application/json");

            expect(request.prefers(["application/xml", "text/xml"])).toBeNull();
        });
    });

    describe("acceptsJson() / acceptsHtml() / acceptsXml() — family predicates", () => {
        // Set-membership predicates (not decisions). Each delegates to the
        // matching AcceptHeader family check. We pin the request-level
        // forwarding plus the primary positive/negative for each family.

        function getRequestWithAccept(acceptHeaderValue: string): HttpRequest
        {
            return testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: { "Accept": acceptHeaderValue },
            }));
        }

        test("acceptsJson() is true for application/json and false for an HTML-only Accept", () => {
            expect(getRequestWithAccept("application/json").acceptsJson()).toBe(true);
            expect(getRequestWithAccept("text/html").acceptsJson()).toBe(false);
        });

        test("acceptsHtml() is true for text/html and false for a JSON-only Accept", () => {
            expect(getRequestWithAccept("text/html").acceptsHtml()).toBe(true);
            expect(getRequestWithAccept("application/json").acceptsHtml()).toBe(false);
        });

        test("acceptsXml() is true for application/xml, true for text/xml, and false for a JSON-only Accept", () => {
            // XML uniquely spans two top-level types (`application/xml` and
            // `text/xml`); the predicate must answer true for either spelling
            // and stay false when neither is acceptable.
            expect(getRequestWithAccept("application/xml").acceptsXml()).toBe(true);
            expect(getRequestWithAccept("text/xml").acceptsXml()).toBe(true);
            expect(getRequestWithAccept("application/json").acceptsXml()).toBe(false);
        });

        test("acceptsXml() is true for a structured `+xml` suffix advertised under the matching family base", () => {
            // `application/xml` in the Accept header is compatible with an
            // `application/...+xml` offered type per the structured-suffix
            // rule; confirms the request-level predicate honours it.
            const request = getRequestWithAccept("application/atom+xml");

            // The header advertises a +xml type; acceptsXml probes the family
            // bases (application/xml | text/xml) against it.
            expect(request.acceptsXml()).toBe(true);
        });
    });

    describe("isXmlHttpRequest() — X-Requested-With detection", () => {
        // The AJAX signal, used as the tie-breaker inside `wantsJson`. The
        // match is case-insensitive on the *value* (`Headers.get` already
        // makes the header *name* case-insensitive), so every realistic
        // casing of the canonical token must read true, and any other value
        // (or absence) must read false.

        function getRequestWithRequestedWith(value: string | null): HttpRequest
        {
            const headers: Record<string, string> = {};
            if (value !== null)
            {
                headers["X-Requested-With"] = value;
            }
            return testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: headers,
            }));
        }

        test("true for the canonical XMLHttpRequest casing", () => {
            expect(getRequestWithRequestedWith("XMLHttpRequest").isXmlHttpRequest()).toBe(true);
        });

        test("true for an all-lowercase xmlhttprequest value (case-insensitive value match)", () => {
            // jQuery and most fetch wrappers send the canonical casing, but
            // the value comparison is explicitly case-insensitive so a client
            // sending the lowercased token is still recognised.
            expect(getRequestWithRequestedWith("xmlhttprequest").isXmlHttpRequest()).toBe(true);
        });

        test("true for a mixed-case XmlHttpRequest value", () => {
            expect(getRequestWithRequestedWith("XmlHttpRequest").isXmlHttpRequest()).toBe(true);
        });

        test("false when the X-Requested-With header is absent", () => {
            // The overwhelmingly common case — a normal browser navigation or
            // server-to-server call sends no such header.
            expect(getRequestWithRequestedWith(null).isXmlHttpRequest()).toBe(false);
        });

        test("false for an unrelated X-Requested-With value", () => {
            // Some legacy clients send other tokens here; only the
            // XMLHttpRequest token counts as an AJAX signal.
            expect(getRequestWithRequestedWith("Fetch").isXmlHttpRequest()).toBe(false);
        });

        test("false for an empty X-Requested-With value", () => {
            // Edge: an explicitly-empty header value is not the AJAX token.
            expect(getRequestWithRequestedWith("").isXmlHttpRequest()).toBe(false);
        });

        test("false for a multi-token value that merely contains the AJAX token (exact match, not substring)", () => {
            // Pins that the check is whole-value equality, not a substring
            // / `includes` test: a value like `fetch XMLHttpRequest` embeds
            // the token but is not itself the token, so it must read false.
            // A regression that relaxed the comparison to `includes(...)`
            // would wrongly treat this as an AJAX call.
            expect(getRequestWithRequestedWith("fetch XMLHttpRequest").isXmlHttpRequest()).toBe(false);
        });
    });

    describe("wantsJson() — the single JSON-vs-HTML content-negotiation decision", () => {
        // The full decision tree from `wantsJson`:
        //
        //   1. JSON acceptable AND HTML acceptable AND header is not indifferent:
        //        - JSON ranks above HTML (lower rankOf index) → true
        //        - HTML ranks above JSON                      → false
        //        - equal rank                                 → defer to isXmlHttpRequest()
        //   2. JSON acceptable, HTML not                      → true
        //   3. HTML acceptable, JSON not                      → false
        //   4. otherwise (indifferent, or neither)            → defer to isXmlHttpRequest()
        //
        // Each branch is pinned independently so a regression that collapses
        // any one of them surfaces on its own test rather than hiding behind
        // a broader case.

        function getRequest(headers: Record<string, string>): HttpRequest
        {
            return testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: headers,
            }));
        }

        test("a JSON-only Accept wants JSON (branch: JSON acceptable, HTML not)", () => {
            expect(getRequest({ Accept: "application/json" }).wantsJson()).toBe(true);
        });

        test("an HTML-only Accept does not want JSON (branch: HTML acceptable, JSON not)", () => {
            // The canonical browser navigation: `Accept: text/html` must
            // resolve to an HTML response, never JSON.
            expect(getRequest({ Accept: "text/html" }).wantsJson()).toBe(false);
        });

        test("an Accept ranking JSON above HTML wants JSON (branch: both acceptable, JSON ranks first)", () => {
            // `application/json` at q=1 outranks `text/html` at q=0.9, so the
            // lower rankOf index is JSON → true.
            const request = getRequest({ Accept: "application/json, text/html;q=0.9" });

            // Guard the premise the assertion rests on: this fixture really
            // does rank JSON above HTML (rank 0 vs 1), so we are exercising
            // the "JSON ranks first" arm, not the equal-rank tie-breaker.
            expect(request.acceptHeader().rankOf(MediaType.Json)).toBeLessThan(
                request.acceptHeader().rankOf(MediaType.Html)
            );
            expect(request.wantsJson()).toBe(true);
        });

        test("an Accept ranking HTML above JSON does not want JSON (branch: both acceptable, HTML ranks first)", () => {
            const request = getRequest({ Accept: "text/html, application/json;q=0.9" });

            expect(request.acceptHeader().rankOf(MediaType.Html)).toBeLessThan(
                request.acceptHeader().rankOf(MediaType.Json)
            );
            expect(request.wantsJson()).toBe(false);
        });

        describe("equal-rank tie-break (both JSON and HTML matched by the same range, header not indifferent)", () => {
            // The inner tie-breaker: when JSON and HTML resolve to the *same*
            // rankOf index — only possible when a single wildcard range
            // matches both — but the header carries extra ranges so it is NOT
            // classified as indifferent. `Accept: */*, text/plain` is the
            // canonical fixture: `*/*` matches both JSON and HTML at index 1,
            // `text/plain` at index 0 matches neither, and the two-range
            // header is not indifferent. The decision then defers to the XHR
            // signal — distinct from the outer indifferent branch.

            test("defers to isXmlHttpRequest() — false without the XHR header", () => {
                const request = getRequest({ Accept: "*/*, text/plain" });

                // Pin the premise: equal rank, both acceptable, not indifferent.
                const accept = request.acceptHeader();
                expect(accept.isIndifferent).toBe(false);
                expect(accept.acceptsJson()).toBe(true);
                expect(accept.acceptsHtml()).toBe(true);
                expect(accept.rankOf(MediaType.Json)).toBe(accept.rankOf(MediaType.Html));

                expect(request.wantsJson()).toBe(false);
            });

            test("defers to isXmlHttpRequest() — true with the XHR header", () => {
                const request = getRequest({
                    Accept:             "*/*, text/plain",
                    "X-Requested-With": "XMLHttpRequest",
                });

                const accept = request.acceptHeader();
                expect(accept.rankOf(MediaType.Json)).toBe(accept.rankOf(MediaType.Html));

                expect(request.wantsJson()).toBe(true);
            });
        });

        describe("indifferent / wildcard tie-break (outer branch)", () => {
            // A bare `*/*` (or an absent Accept) is *indifferent*: the client
            // expressed no preference at all. The first `if` is skipped
            // because of the `!isIndifferent` guard, JSON and HTML are both
            // acceptable so the middle branches are skipped too, and the
            // method falls through to the final `return isXmlHttpRequest()`.

            test("a bare */* without the XHR header does not want JSON", () => {
                // A wildcard client with no AJAX signal is treated as a
                // browser-like caller → HTML.
                expect(getRequest({ Accept: "*/*" }).wantsJson()).toBe(false);
            });

            test("a bare */* WITH the XHR header wants JSON", () => {
                expect(getRequest({
                    Accept:             "*/*",
                    "X-Requested-With": "XMLHttpRequest",
                }).wantsJson()).toBe(true);
            });

            test("an absent Accept header without the XHR header does not want JSON", () => {
                // Absent Accept is modelled as indifferent; with no AJAX
                // signal the decision is HTML.
                const request = testRequest(new Request("https://voltis.test/resource", {
                    method: "GET",
                }));

                expect(request.wantsJson()).toBe(false);
            });

            test("an absent Accept header WITH the XHR header wants JSON", () => {
                // The classic fetch()/jQuery AJAX call that omits Accept but
                // sets X-Requested-With — the request must be served JSON.
                const request = testRequest(new Request("https://voltis.test/resource", {
                    method:  "GET",
                    headers: { "X-Requested-With": "XMLHttpRequest" },
                }));

                expect(request.wantsJson()).toBe(true);
            });
        });
    });

    describe("xml() — whole-body XML parsing with the hardened parser", () => {
        // `request.xml()` is the XML counterpart to `request.json()`. It
        // guards the Content-Type is XML-family, then routes the body through
        // the security-hardened XmlBodyParser; the body layer translates any
        // parser throw into a MalformedBodyException (400). Three distinct
        // rejection reasons share that one exception class and MUST stay
        // distinguishable by message:
        //
        //   A. wrong Content-Type → 'Expected request body to be XML, but
        //      Content-Type was "<type>".'  (fails before the body is read)
        //   B. unparseable body   → 'The request body is not valid XML.'
        //      (fires for malformed XML, DOCTYPE, depth/entity overruns,
        //      with the parser's specific reason preserved on `cause`)
        //   C. empty body         → 'Cannot parse request body as XML
        //      because the body is empty.'  (the client sent nothing —
        //      a different client mistake from sending garbage)

        function xmlRequest(body: string, contentType: string | null): HttpRequest
        {
            const headers: Record<string, string> = {};
            if (contentType !== null)
            {
                headers["Content-Type"] = contentType;
            }
            return testRequest(new Request("https://voltis.test/feed", {
                method:  "POST",
                headers: headers,
                body:    body,
            }));
        }

        describe("Content-Type guard — accepted XML-family types", () => {
            test("parses a well-formed body under application/xml", async () => {
                const request = xmlRequest("<root><item>1</item></root>", MediaType.Xml);

                const parsed = await request.xml();

                // fast-xml-parser returns string leaf values (coercion is
                // deliberately off) — `1` comes back as the string "1".
                expect(parsed).toEqual({ root: { item: "1" } });
            });

            test("parses a well-formed body under text/xml", async () => {
                const request = xmlRequest("<root><item>x</item></root>", MediaType.XmlText);

                const parsed = await request.xml();

                expect(parsed).toEqual({ root: { item: "x" } });
            });

            test("parses a well-formed body under a structured `+xml` suffix (e.g. application/atom+xml)", async () => {
                // RFC 6839 structured suffixes: the guard accepts any
                // `*/*+xml` media type as XML-family, mirroring the `+json`
                // acceptance on the JSON path.
                const request = xmlRequest("<feed><title>Hi</title></feed>", "application/atom+xml");

                const parsed = await request.xml();

                expect(parsed).toEqual({ feed: { title: "Hi" } });
            });

            test("a charset parameter on an XML Content-Type does not change the guard's decision", async () => {
                // `application/xml; charset=utf-8` must be recognised by its
                // base media type, ignoring the parameter section — the same
                // contract the JSON guard upholds.
                const request = xmlRequest("<root/>", "application/xml; charset=utf-8");

                const parsed = await request.xml();

                expect(parsed).toEqual({ root: "" });
            });

            test("a missing Content-Type is permitted and the body is parsed as XML (curl-friendly)", async () => {
                // Mirrors the JSON body contract: a body with no declared
                // Content-Type is treated as the expected format rather than
                // rejected, so simple clients keep working.
                const request = testRequest(new Request("https://voltis.test/feed", {
                    method: "POST",
                    body:   "<root><item>1</item></root>",
                }));

                // Premise: this really is a body-less-header request that the
                // runtime still sees as having a body.
                expect(request.header("Content-Type")).toBeNull();

                const parsed = await request.xml();

                expect(parsed).toEqual({ root: { item: "1" } });
            });
        });

        describe("Content-Type guard — wrong-Content-Type rejection (path A)", () => {
            test("a JSON Content-Type is rejected with UnsupportedMediaTypeException (415) naming the offending Content-Type", async () => {
                // Path A: the guard fails on the declared media type before
                // the body is ever read — a media-type refusal (415), not a
                // malformed-content 400. The message and `mediaType` must
                // NAME the rejected type so the client can see what it sent
                // wrong.
                const request = xmlRequest("<root/>", MediaType.Json);

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
                if (caught instanceof UnsupportedMediaTypeException)
                {
                    expect(caught.statusCode).toBe(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
                    expect(caught.code).toBe("unsupported_media_type");
                    // The Content-Type guard message — names the offending
                    // type (normalised to lower case by ContentTypeHeader).
                    expect(caught.message).toContain("Expected request body to be XML");
                    expect(caught.message).toContain("application/json");
                    expect(caught.mediaType).toBe("application/json");
                }
            });

            test("Regression: the wrong-Content-Type rejection (path A) is a different exception class from the invalid-body rejection (path B)", async () => {
                // The two rejection reasons are distinct client mistakes with
                // distinct status codes: wrong declared type → 415, broken
                // content of an accepted type → 400. This canary pins that
                // path A throws the 415 class and NOT the 400 class, so a
                // refactor that collapsed the two paths into one exception
                // would fail loudly here.
                const request = xmlRequest("<root/>", MediaType.Json);

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
                expect(caught).not.toBeInstanceOf(MalformedBodyException);
                expect((caught as UnsupportedMediaTypeException).message).not.toContain("not valid XML");
            });

            test("the wrong-Content-Type guard fires even when the body would itself be invalid XML — Content-Type is checked first", async () => {
                // Ordering pin: the guard short-circuits before the parser
                // runs, so a JSON-typed request whose body is also garbage XML
                // still reports the media-type reason (path A, 415), not the
                // invalid-body reason (path B, 400).
                const request = xmlRequest("<not valid xml", MediaType.Json);

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
                expect((caught as UnsupportedMediaTypeException).message).toContain("Expected request body to be XML");
                expect((caught as UnsupportedMediaTypeException).message).not.toContain("not valid XML");
            });
        });

        describe("body parsing — invalid-body rejection (path B)", () => {
            test("a structurally malformed XML body raises MalformedBodyException with the invalid-body message and the parser error as cause", async () => {
                // Path B: the Content-Type is fine but the document is not
                // well-formed. The throw from XmlBodyParser is wrapped, so the
                // status is 400 and the underlying reason is preserved on
                // `cause` for diagnostics. `<not valid xml` has no closing `>`
                // and no recognisable tag, so the well-formedness pre-pass
                // rejects it before the object parser ever runs.
                const request = xmlRequest("<not valid xml", MediaType.Xml);

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedBodyException);
                if (caught instanceof MalformedBodyException)
                {
                    expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                    expect(caught.code).toBe("malformed_body");
                    expect(caught.message).toContain("not valid XML");
                    expect(caught.cause).toBeInstanceOf(Error);
                    expect((caught.cause as Error).message).toContain("Malformed XML");
                }
            });

            test("Regression: a body fast-xml-parser would once have leniently best-effort-parsed (mismatched tags) is now rejected as an invalid body", async () => {
                // Before the well-formedness pre-pass, `<a><b></a>` parsed
                // leniently to { a: { b: "" } } and request.xml() returned that
                // partial object. Strict parsing now rejects it at the boundary —
                // a 400 with the invalid-body message and the well-formedness
                // reason preserved on cause — locking the lenient→strict change
                // end-to-end at request.xml().
                const request = xmlRequest("<a><b></a>", MediaType.Xml);

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedBodyException);
                if (caught instanceof MalformedBodyException)
                {
                    expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                    expect(caught.message).toContain("not valid XML");
                    expect(caught.cause).toBeInstanceOf(Error);
                    expect((caught.cause as Error).message).toContain("Malformed XML");
                }
            });

            test("Regression: a DOCTYPE body is rejected as an invalid body (path B), not as a wrong Content-Type", async () => {
                // Security contract: the hardened parser rejects any
                // `<!DOCTYPE` outright (XXE / entity-expansion door). That
                // rejection is a body-parse failure, so it travels path B and
                // carries the invalid-body message — NOT path A. Pinning the
                // message side keeps the two reasons distinguishable and locks
                // the DOCTYPE-rejection security posture against a regression
                // that stopped wrapping the parser throw.
                const request = xmlRequest(
                    "<!DOCTYPE foo [<!ENTITY xxe SYSTEM \"file:///etc/passwd\">]><root>&xxe;</root>",
                    MediaType.Xml
                );

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedBodyException);
                if (caught instanceof MalformedBodyException)
                {
                    expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                    // Path B message — and explicitly not the path A wording.
                    expect(caught.message).toContain("not valid XML");
                    expect(caught.message).not.toContain("Expected request body to be XML");
                    // The DOCTYPE-specific reason is preserved on cause for
                    // diagnostics even though it never reaches the response.
                    expect(caught.cause).toBeInstanceOf(Error);
                    expect((caught.cause as Error).message).toContain("DOCTYPE");
                }
            });

            test("Regression: wrong Content-Type and invalid body remain distinguishable — by exception class and by status code", async () => {
                // The central contract for this method, asserted as a single
                // comparison so a future change that re-unified the two paths
                // fails loudly here. Wrong Content-Type (415) and unparseable
                // body (400) are different client mistakes and a caller (or a
                // log pipeline) may legitimately branch on which occurred.
                const wrongContentTypeRequest = xmlRequest("<root/>", MediaType.Json);
                const invalidBodyRequest = xmlRequest("<not valid xml", MediaType.Xml);

                let wrongContentTypeCaught: unknown = null;
                let invalidBodyCaught: unknown = null;

                try { await wrongContentTypeRequest.xml(); }
                catch (error) { wrongContentTypeCaught = error; }

                try { await invalidBodyRequest.xml(); }
                catch (error) { invalidBodyCaught = error; }

                expect(wrongContentTypeCaught).toBeInstanceOf(UnsupportedMediaTypeException);
                expect(invalidBodyCaught).toBeInstanceOf(MalformedBodyException);
                expect((wrongContentTypeCaught as UnsupportedMediaTypeException).statusCode)
                    .not.toBe((invalidBodyCaught as MalformedBodyException).statusCode);
            });
        });

        describe("body parsing — edge cases", () => {
            test("an empty body under an XML Content-Type surfaces as the empty-body MalformedBodyException (path C), not an unhandled 500", async () => {
                // The empty-document guard in HttpRequestBody.parseXml fires
                // for a zero-length body and throws the typed 400 directly,
                // with its own message — the client sent nothing, which is a
                // different client mistake from sending garbage (path B). The
                // body is a genuinely empty string so it trips the length===0
                // empty-document guard upstream, before the well-formedness
                // pre-pass runs — a whitespace-only body would instead be
                // rejected as malformed XML, a different path.
                // An explicit Content-Type keeps `hasBody` true so xml() runs.
                const request = testRequest(new Request("https://voltis.test/feed", {
                    method:  "POST",
                    headers: { "Content-Type": MediaType.Xml },
                    body:    "",
                }));

                // Premise: the runtime must still see this as a request that
                // carries a body, otherwise the empty-document guard is never
                // reached and the assertion below would be vacuous.
                expect(request.hasBody).toBe(true);

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedBodyException);
                if (caught instanceof MalformedBodyException)
                {
                    expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                    // Path C wording — and explicitly neither of the other
                    // two rejection reasons.
                    expect(caught.message).toContain("the body is empty");
                    expect(caught.message).not.toContain("not valid XML");
                    expect(caught.message).not.toContain("Expected request body to be XML");
                }
            });

            test("Regression: a deeply-nested XML body is rejected by the nesting-depth cap (maxNestedTags), not parsed into a deep object", async () => {
                // Security contract: the hardened parser caps nesting depth
                // (`maxNestedTags`) to defeat deeply-nested-XML DoS. That cap
                // is a documented hardening control, so it needs a regression
                // guard: a well-formed but pathologically deep document would
                // otherwise parse cleanly into an arbitrarily deep object and
                // a regression removing the cap would ship silently green.
                // 200 levels sits comfortably past the configured limit so the
                // fixture is unambiguously on the reject side. The DoS-guard
                // reason is pinned on the preserved cause so the rejection is
                // tied to the depth cap specifically, not any path-B failure.
                const depth = 200;
                const deeplyNested = `${"<a>".repeat(depth)}x${"</a>".repeat(depth)}`;
                const request = xmlRequest(deeplyNested, MediaType.Xml);

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedBodyException);
                if (caught instanceof MalformedBodyException)
                {
                    expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                    expect(caught.message).toContain("not valid XML");
                    expect(caught.cause).toBeInstanceOf(Error);
                    expect((caught.cause as Error).message).toContain("nested tags");
                }
            });

            test("Regression: an XML body carrying a `__proto__` tag is rejected by the prototype-pollution guard and never pollutes Object.prototype", async () => {
                // Security contract: a `<__proto__>` element must never write
                // through to Object.prototype while the parser builds its
                // object tree. The hardened parser blocks the dangerous tag
                // name, so xml() rejects the document as an invalid body
                // (path B, MalformedBodyException) rather than producing a
                // polluted object.
                //
                // Two things are pinned here, both load-bearing:
                //  1. The rejection is specifically the prototype-pollution
                //     guard firing — confirmed via the preserved cause naming
                //     `__proto__`. Without this, a regression that dropped the
                //     guard but left the document failing for an unrelated
                //     reason (e.g. a generic malformed-tag rejection) would
                //     still satisfy a bare `instanceof MalformedBodyException`
                //     and ship green — the wrong-reason failure mode.
                //  2. The prototype chain stays clean regardless.
                const request = xmlRequest(
                    "<root><__proto__><polluted>yes</polluted></__proto__></root>",
                    MediaType.Xml
                );

                let caught: unknown = null;
                try
                {
                    await request.xml();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedBodyException);
                if (caught instanceof MalformedBodyException)
                {
                    expect(caught.statusCode).toBe(HttpStatus.BAD_REQUEST);
                    expect(caught.message).toContain("not valid XML");
                    // Pin the dangerous-property guard as the reason via the
                    // preserved cause, not just any path-B rejection.
                    expect(caught.cause).toBeInstanceOf(Error);
                    expect((caught.cause as Error).message).toContain("__proto__");
                }

                // The prototype must be untouched regardless of how the
                // dangerous tag was handled.
                expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
                expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
            });

            test("a typed xml<T>() call returns the parsed object shaped to the caller's generic", async () => {
                // The generic is a compile-time convenience with no runtime
                // coercion — pinning that the value flows through unchanged
                // and the declared type is purely a view over it.
                interface Feed { feed: { title: string } }

                const request = xmlRequest("<feed><title>Voltis</title></feed>", MediaType.Xml);

                const parsed = await request.xml<Feed>();

                expect(parsed.feed.title).toBe("Voltis");
            });
        });
    });

    describe("proxy-aware surfaces share one resolution", () => {
        test("request.host()/port()/scheme()/secure() agree with request.url.host/port/scheme/isSecure()", () => {
            const resolver = new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" })
            );
            const request = testRequest(
                new Request("http://10.0.0.7/x", {
                    headers: {
                        "X-Forwarded-Proto": "https",
                        "X-Forwarded-Host": "api.example.com",
                        "X-Forwarded-Port": "8443",
                    },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolver }
            );

            // host() and port() delegate to url.host / url.port, so they are
            // identical by construction and carry the same non-null contract.
            expect(request.host()).toBe(request.url.host);
            expect(request.port()).toBe(request.url.port);
            expect(request.scheme()).toBe(request.url.scheme);
            expect(request.secure()).toBe(request.url.isSecure());
            expect(request.host()).toBe("api.example.com");
            expect(request.port()).toBe(8443);
            expect(request.url.scheme).toBe("https");
        });

        test("host() and port() return the parsed URL authority (non-null) in direct mode, matching url.host/url.port", () => {
            // The alignment: request.host()/port() carry url.host/url.port's
            // non-null contract rather than ResolvedForwarding's defensive
            // `| null`. With no proxy trusted and nothing forwarded, both
            // surface the parsed URL's authority — never null — so a caller
            // switching between request.host() and request.url.host gets the
            // same value and the same type.
            const request = testRequest(
                new Request("https://voltis.test:8443/users"),
                { remoteIp: "198.51.100.7" }
            );

            expect(request.host()).toBe("voltis.test");
            expect(request.host()).toBe(request.url.host);
            expect(request.port()).toBe(8443);
            expect(request.port()).toBe(request.url.port);
        });
    });

    describe("trustedHost() / tryTrustedHost() — allowlist-validated host accessor", () => {
        // The security contract: `host()` returns the effective host whether
        // or not an allowlist is configured (proxy/client-asserted when not).
        // `trustedHost()` is the GUARANTEE variant — it only hands back a host
        // when a `config('http').trustedHosts` allowlist exists (so the
        // kernel firewall has already rejected any non-matching host with 400
        // before a handler runs). With no allowlist there is nothing to rely
        // on, so it fails loud rather than silently trusting a client-
        // controllable host in URL-building code. `tryTrustedHost()` is the
        // Result counterpart for callers that prefer to branch on the
        // misconfiguration instead of throwing.
        //
        // Both accessors gate purely on `hasTrustedHostAllowlist` — whether
        // an allowlist STRING was configured — NOT on whether the current
        // request's host happens to match it (the firewall owns matching).
        // These tests therefore pin the configured-vs-unconfigured split, the
        // exact error class on the failure path, and that the returned host is
        // the same value `host()` resolves.

        // A resolver whose trusted-proxy range opens the gate AND whose
        // trustedHosts allowlist makes `hasTrustedHostAllowlist` true. The
        // request peer (10.0.0.7) sits inside the trusted range so the
        // X-Forwarded-Host below is honoured.
        function resolverWithHostAllowlist(): ForwardedHeaderResolver
        {
            return new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies: "10.0.0.0/8",
                    trustedHosts:   "api.example.com",
                })
            );
        }

        // The same trusted-proxy gate but with NO trustedHosts key, so
        // `hasTrustedHostAllowlist` is false. The forwarded host is still
        // resolved (the proxy is trusted) — it is just not allowlist-backed.
        function resolverWithoutHostAllowlist(): ForwardedHeaderResolver
        {
            return new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" })
            );
        }

        test("trustedHost() returns the effective host when a trustedHosts allowlist is configured", () => {
            // Happy path: an allowlist exists, so the firewall has vouched for
            // the host and the accessor returns it. The value must equal the
            // proxy-resolved `host()` — trustedHost() adds the guarantee, not
            // a different value.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "api.example.com" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolverWithHostAllowlist() }
            );

            expect(request.trustedHost()).toBe("api.example.com");
            expect(request.trustedHost()).toBe(request.host());
        });

        test("trustedHost() returns the direct-connection host when an allowlist is configured but nothing is forwarded", () => {
            // The allowlist gate is about CONFIGURATION presence, not about a
            // forwarded header being present. With an allowlist configured but
            // a direct request (no X-Forwarded-Host), the accessor still
            // returns — yielding the parsed URL authority — because the
            // firewall validates whatever host is effective, forwarded or not.
            const request = testRequest(
                new Request("http://api.example.com/users"),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolverWithHostAllowlist() }
            );

            expect(request.trustedHost()).toBe("api.example.com");
        });

        test("trustedHost() throws TrustedHostNotConfiguredError when NO allowlist is configured", () => {
            // The fail-loud contract. Without an allowlist there is no
            // firewall validation to rely on, so the accessor refuses to hand
            // back a merely-asserted host. Pinned by the SPECIFIC error class
            // (instanceof) rather than a bare `toThrow()`: a regression that
            // threw some other error (or stopped throwing) must surface here.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "api.example.com" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolverWithoutHostAllowlist() }
            );

            expect(() => request.trustedHost()).toThrow(TrustedHostNotConfiguredError);
        });

        test("trustedHost() throws even in the default direct-connection scenario (no resolver supplied)", () => {
            // The most common test/dev construction: no resolver at all, so
            // the disabled resolver is used and `hasTrustedHostAllowlist` is
            // false. A developer reaching for trustedHost() in that state must
            // get the loud misconfiguration error, not a silently-unvalidated
            // host. The thrown error's message names the trustedHosts config
            // key so the developer knows exactly what to configure.
            const request = testRequest(new Request("https://voltis.test/users"));

            let caught: unknown = null;
            try
            {
                request.trustedHost();
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(TrustedHostNotConfiguredError);
            if (caught instanceof TrustedHostNotConfiguredError)
            {
                expect(caught.code).toBe("trusted-host-not-configured");
                expect(caught.message).toContain("trustedHosts");
            }
        });

        test("tryTrustedHost() returns Result.ok(host) when a trustedHosts allowlist is configured", () => {
            // The Result-flavoured happy path: an allowlist exists, so the
            // host is firewall-validated and arrives in the Ok slot, equal to
            // `host()`.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "api.example.com" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolverWithHostAllowlist() }
            );

            const result = request.tryTrustedHost();

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBe("api.example.com");
                expect(result.value).toBe(request.host());
            }
        });

        test("tryTrustedHost() returns Result.error(TrustedHostNotConfiguredError) when NO allowlist is configured", () => {
            // The Result-flavoured failure path. The error must be the SAME
            // class trustedHost() throws — one taxonomy — so a caller can
            // branch on the misconfiguration (e.g. fall back to a canonical
            // host from config) instead of throwing. Pinned by instanceof on
            // the held error, not a bare `.isError()`, so a regression that
            // returned a different error class would be caught.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "api.example.com" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolverWithoutHostAllowlist() }
            );

            const result = request.tryTrustedHost();

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(TrustedHostNotConfiguredError);
                expect(result.error.code).toBe("trusted-host-not-configured");
            }
        });

        test("tryTrustedHost().unwrap() re-throws the held TrustedHostNotConfiguredError — the bridge back to trustedHost()", () => {
            // The Result/throw equivalence: `trustedHost()` is literally
            // `tryTrustedHost().unwrap()`, so unwrapping the error result must
            // throw the very same class. Pins the bridge so the two accessors
            // can never diverge in their failure transport.
            const request = testRequest(new Request("https://voltis.test/users"));

            const result = request.tryTrustedHost();

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(() => result.unwrap()).toThrow(TrustedHostNotConfiguredError);
            }
        });

        test("a wildcard host allowlist still counts as configured — tryTrustedHost() returns Result.ok", () => {
            // Edge: a pattern allowlist (`*.example.com`) is still a configured
            // allowlist, so `hasTrustedHostAllowlist` is true and the accessor
            // returns rather than throwing. The host resolves through the
            // trusted proxy and matches the wildcard, so the firewall would
            // have admitted it — the accessor reflects "an allowlist exists",
            // which is the gate it is documented to honour.
            const resolver = new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies: "10.0.0.0/8",
                    trustedHosts:   "*.example.com",
                })
            );
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "api.example.com" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolver }
            );

            const result = request.tryTrustedHost();

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBe("api.example.com");
            }
        });

        test("the accessor gates on allowlist PRESENCE, not per-request membership — a host OUTSIDE the configured allowlist is still returned (firewall owns matching)", () => {
            // The division of responsibility that defines these accessors.
            // `trustedHost()` / `tryTrustedHost()` ask one question only: "is
            // a trustedHosts allowlist configured at all?" — NOT "does THIS
            // request's host belong to it?". Membership enforcement lives in
            // the kernel's trusted-host firewall, which rejects a non-matching
            // host with 400 BEFORE any handler (and therefore before any
            // accessor call) runs. By the time userland reaches this accessor,
            // a configured allowlist means the host has already been vouched
            // for; the accessor exists to make a MISSING allowlist fail loud,
            // not to re-run the membership check.
            //
            // Fixture proves the gate is presence, not membership: an allowlist
            // of `api.example.com` is configured, but a trusted proxy forwards
            // `evil.attacker.com` — a host the allowlist does NOT contain
            // (`isTrustedHost(host) === false`). Because the accessor gates on
            // PRESENCE, it still returns that host. This is only safe in
            // production because the firewall would already have 400'd this
            // request; in this unit the firewall is out of the picture, so we
            // observe the raw accessor contract directly.
            //
            // Regression guard: a change that pushed membership filtering INSIDE
            // the accessor (so it threw / returned an error for an
            // out-of-allowlist host) would be a CONTRACT CHANGE — it would make
            // these assertions fail and must be a deliberate, reviewed decision,
            // not an incidental edit. Pinning the exact returned host (not a
            // bare `.isOk()`) locks that contract: the presence gate passed and
            // the un-filtered effective host came back verbatim.
            const resolver = resolverWithHostAllowlist();
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "evil.attacker.com" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolver }
            );

            // Premise: the effective host is the forwarded one, and it is
            // genuinely NOT a member of the configured allowlist — so this case
            // really exercises the presence-vs-membership split rather than a
            // host that happens to match.
            expect(request.host()).toBe("evil.attacker.com");
            expect(resolver.hasTrustedHostAllowlist).toBe(true);
            expect(resolver.isTrustedHost(request.host())).toBe(false);

            // tryTrustedHost(): presence gate passes -> Result.ok(host), even
            // though the host is outside the allowlist.
            const result = request.tryTrustedHost();
            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBe("evil.attacker.com");
                expect(result.value).toBe(request.host());
            }

            // trustedHost(): same presence gate -> returns the host verbatim,
            // does NOT throw despite the membership miss.
            expect(request.trustedHost()).toBe("evil.attacker.com");
        });

        test("a blank/whitespace-only trustedHosts string is treated as NO allowlist — trustedHost() throws", () => {
            // Edge: userland config that sets `trustedHosts: '   '` (or an
            // empty string) must NOT be mistaken for a configured allowlist.
            // TrustedProxyConfiguration trims and drops blank tokens, so the
            // matcher is empty and `hasTrustedHostAllowlist` is false — the
            // accessor must fail loud exactly as if the key were omitted,
            // never silently treating a typo'd-empty allowlist as "all hosts
            // trusted".
            const resolver = new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies: "10.0.0.0/8",
                    trustedHosts:   "   ",
                })
            );
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Host": "api.example.com" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolver }
            );

            expect(() => request.trustedHost()).toThrow(TrustedHostNotConfiguredError);
        });
    });

    describe("hasConflictingForwardedHeaders() — RFC 7239 ambiguity flag for the kernel firewall", () => {
        // Read by the kernel's forwarded-header firewall to reject (400) a
        // request that a trusted edge sent ambiguously: under RFC 7239 mode
        // (`useForwardedHeader: true`) the edge is expected to send the
        // standard `Forwarded` header and STRIP the legacy `X-Forwarded-*`
        // family. A trusted peer presenting BOTH families is contradictory —
        // the flag goes true and the resolver declines to resolve anything
        // from the conflicting headers. The flag is true ONLY in that precise
        // intersection: trusted peer AND RFC 7239 mode AND both header
        // families present. Every other arrangement reads false.

        // RFC 7239 mode, trusting the 10.0.0.0/8 range.
        function rfc7239Resolver(): ForwardedHeaderResolver
        {
            return new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies:     "10.0.0.0/8",
                    useForwardedHeader: true,
                })
            );
        }

        test("true when a trusted peer sends BOTH a Forwarded header and an X-Forwarded-* header under RFC 7239 mode", () => {
            // The exact conflict the firewall rejects. The peer is trusted, RFC
            // 7239 mode is on, and the request carries both the standard
            // `Forwarded` header and a legacy `X-Forwarded-For` — an ambiguous
            // state that must be flagged.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: {
                        "Forwarded":       "for=203.0.113.9;proto=https",
                        "X-Forwarded-For": "203.0.113.9",
                    },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: rfc7239Resolver() }
            );

            expect(request.hasConflictingForwardedHeaders()).toBe(true);
        });

        test("false when a trusted peer sends ONLY the standard Forwarded header under RFC 7239 mode (the well-behaved edge)", () => {
            // The correct RFC 7239 edge behaviour: `Forwarded` alone, no legacy
            // family. No ambiguity, so the flag stays false and resolution
            // proceeds normally.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "Forwarded": "for=203.0.113.9;proto=https" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: rfc7239Resolver() }
            );

            expect(request.hasConflictingForwardedHeaders()).toBe(false);
        });

        test("false when a trusted peer sends ONLY X-Forwarded-* headers under RFC 7239 mode (Forwarded absent)", () => {
            // The conflict requires the `Forwarded` header to be present; the
            // legacy family alone is not a conflict. With `Forwarded` absent
            // the flag is false even though X-Forwarded-For is present.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-For": "203.0.113.9" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: rfc7239Resolver() }
            );

            expect(request.hasConflictingForwardedHeaders()).toBe(false);
        });

        test("false when BOTH header families are present but the peer is UNTRUSTED (the gate forecloses any conflict)", () => {
            // The security gate runs first: an untrusted peer's forwarded
            // headers are never read at all, so there is nothing to conflict.
            // A direct attacker sending both families to an RFC-7239-mode app
            // must NOT be able to trip the firewall's conflict path — the flag
            // is false because the peer (8.8.8.8) is outside the trusted range.
            const request = testRequest(
                new Request("http://8.8.8.8/users", {
                    headers: {
                        "Forwarded":       "for=203.0.113.9;proto=https",
                        "X-Forwarded-For": "203.0.113.9",
                    },
                }),
                { remoteIp: "8.8.8.8", scheme: HttpScheme.Http, trustedProxyResolver: rfc7239Resolver() }
            );

            expect(request.hasConflictingForwardedHeaders()).toBe(false);
        });

        test("false when both header families are present from a trusted peer but RFC 7239 mode is OFF", () => {
            // The conflict check only runs under RFC 7239 mode. With
            // `useForwardedHeader` off (the X-Forwarded-* default), a trusted
            // peer sending both families is the normal legacy arrangement —
            // the `Forwarded` header is simply ignored and there is no
            // conflict to flag.
            const legacyResolver = new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" })
            );
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: {
                        "Forwarded":       "for=203.0.113.9;proto=https",
                        "X-Forwarded-For": "203.0.113.9",
                    },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: legacyResolver }
            );

            expect(request.hasConflictingForwardedHeaders()).toBe(false);
        });

        test("false on a plain request with no forwarded headers and no resolver (the default test scenario)", () => {
            // The zero-config baseline: no resolver, no headers. Resolution is
            // the disabled direct-connection path, so there is no conflict.
            const request = testRequest(new Request("https://voltis.test/users"));

            expect(request.hasConflictingForwardedHeaders()).toBe(false);
        });

        test("false when a trusted peer sends a present-but-blank Forwarded header alongside X-Forwarded-* under RFC 7239 mode", () => {
            // Edge: a `Forwarded` header that is present but whitespace-only is
            // treated as absent by the conflict check (it trims to empty), so
            // pairing it with X-Forwarded-For is NOT a conflict. Pins that the
            // check keys off a meaningful `Forwarded` value, not the bare
            // presence of the header name.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: {
                        "Forwarded":       "   ",
                        "X-Forwarded-For": "203.0.113.9",
                    },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: rfc7239Resolver() }
            );

            expect(request.hasConflictingForwardedHeaders()).toBe(false);
        });
    });

    describe("basePath() — delegation to url.basePath (external mount point)", () => {
        // `basePath()` is a thin convenience for `request.url.basePath`: the
        // external base path from a trusted `X-Forwarded-Prefix`, or '' when
        // prefix support is off or no prefix is forwarded. It affects
        // generated URLs only — never routing or `request.path`. These tests
        // pin the delegation and the on/off gating; the prefix-normalisation
        // and fail-closed rules are covered exhaustively in the resolver's own
        // suite.

        // Trusts 10.0.0.0/8 AND honours X-Forwarded-Prefix.
        function prefixHonouringResolver(): ForwardedHeaderResolver
        {
            return new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies:     "10.0.0.0/8",
                    useForwardedPrefix: true,
                })
            );
        }

        test("returns the trusted X-Forwarded-Prefix and equals request.url.basePath", () => {
            // The happy path: a trusted proxy forwards `/api/v1` as the mount
            // point, prefix support is on, so basePath() surfaces it — and
            // returns the identical value as the underlying url.basePath, since
            // it delegates straight through.
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Prefix": "/api/v1" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: prefixHonouringResolver() }
            );

            expect(request.basePath()).toBe("/api/v1");
            expect(request.basePath()).toBe(request.url.basePath);
        });

        test("returns '' when prefix support is off even though a trusted peer forwards X-Forwarded-Prefix", () => {
            // Off-switch pin: without `useForwardedPrefix`, the forwarded
            // prefix is ignored entirely (basePath is empty) even from a
            // trusted peer. A regression that honoured the header by default
            // would surface here.
            const resolverWithoutPrefix = new ForwardedHeaderResolver(
                TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" })
            );
            const request = testRequest(
                new Request("http://10.0.0.7/users", {
                    headers: { "X-Forwarded-Prefix": "/api/v1" },
                }),
                { remoteIp: "10.0.0.7", scheme: HttpScheme.Http, trustedProxyResolver: resolverWithoutPrefix }
            );

            expect(request.basePath()).toBe("");
            expect(request.basePath()).toBe(request.url.basePath);
        });

        test("returns '' for a plain request with no resolver and no prefix (the default test scenario)", () => {
            // The zero-config baseline: no proxy, no prefix header — basePath
            // is empty and never affects request.path.
            const request = testRequest(new Request("https://voltis.test/users/profile"));

            expect(request.basePath()).toBe("");
            expect(request.basePath()).toBe(request.url.basePath);
            // The base path is purely cosmetic for generated URLs — it must
            // never leak into the routed path.
            expect(request.path).toBe("/users/profile");
        });
    });

    describe("HTTP method predicates", () => {
        function requestWithMethod(method: string): HttpRequest
        {
            return testRequest(new Request("https://voltis.test/resource", { method: method }));
        }

        test("isGet() is true only for GET", () => {
            expect(requestWithMethod("GET").isGet()).toBe(true);
            expect(requestWithMethod("POST").isGet()).toBe(false);
            expect(requestWithMethod("HEAD").isGet()).toBe(false);
        });

        test("isHead() is true only for HEAD", () => {
            expect(requestWithMethod("HEAD").isHead()).toBe(true);
            expect(requestWithMethod("GET").isHead()).toBe(false);
        });

        test("isPost() is true only for POST", () => {
            expect(requestWithMethod("POST").isPost()).toBe(true);
            expect(requestWithMethod("GET").isPost()).toBe(false);
            expect(requestWithMethod("PUT").isPost()).toBe(false);
        });

        test("isPut() is true only for PUT", () => {
            expect(requestWithMethod("PUT").isPut()).toBe(true);
            // Negatives guard the mirror-method hazard: a wrong enum constant
            // (checking POST or PATCH) would still pass its own positive case.
            expect(requestWithMethod("POST").isPut()).toBe(false);
            expect(requestWithMethod("PATCH").isPut()).toBe(false);
        });

        test("isPatch() is true only for PATCH", () => {
            expect(requestWithMethod("PATCH").isPatch()).toBe(true);
            expect(requestWithMethod("PUT").isPatch()).toBe(false);
            expect(requestWithMethod("POST").isPatch()).toBe(false);
        });

        test("isDelete() is true only for DELETE", () => {
            expect(requestWithMethod("DELETE").isDelete()).toBe(true);
            expect(requestWithMethod("GET").isDelete()).toBe(false);
            expect(requestWithMethod("PUT").isDelete()).toBe(false);
        });

        test("isOptions() is true only for OPTIONS", () => {
            expect(requestWithMethod("OPTIONS").isOptions()).toBe(true);
            expect(requestWithMethod("GET").isOptions()).toBe(false);
        });

        test("isMethod() compares the verb against a given HttpMethod", () => {
            const request = requestWithMethod("PATCH");

            expect(request.isMethod(HttpMethod.PATCH)).toBe(true);
            expect(request.isMethod(HttpMethod.PUT)).toBe(false);
        });
    });

    describe("isJson() — request body Content-Type family predicate", () => {
        test("is true for application/json", () => {
            expect(jsonRequest("{}", "application/json").isJson()).toBe(true);
        });

        test("is true for a +json structured suffix (RFC 6839)", () => {
            expect(jsonRequest("{}", "application/ld+json").isJson()).toBe(true);
            expect(jsonRequest("{}", "application/vnd.api+json").isJson()).toBe(true);
        });

        test("ignores the charset parameter", () => {
            expect(jsonRequest("{}", "application/json; charset=utf-8").isJson()).toBe(true);
        });

        test("is case-insensitive because the media type is normalised", () => {
            expect(jsonRequest("{}", "Application/JSON").isJson()).toBe(true);
        });

        test("is false for non-JSON media types", () => {
            expect(jsonRequest("{}", "text/html").isJson()).toBe(false);
            expect(jsonRequest("{}", "application/xml").isJson()).toBe(false);
            expect(jsonRequest("{}", "text/plain").isJson()).toBe(false);
        });

        test("is false for a media type that merely contains 'json' as a substring", () => {
            // Pins the exact-base/suffix contract — application/jsonish is not JSON.
            expect(jsonRequest("{}", "application/jsonish").isJson()).toBe(false);
        });

        test("is false when no Content-Type header is present", () => {
            // Deliberate asymmetry with validate() / parseJsonBody(), which treat a
            // missing Content-Type as JSON for curl-friendliness. isJson() reports
            // only what the client declared, and an absent header is no declaration.
            expect(jsonRequest("{}", null).isJson()).toBe(false);
        });

        test("is false for an empty Content-Type header", () => {
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "" },
                body:    "{}",
            }));

            expect(request.isJson()).toBe(false);
        });
    });

    describe("bearerToken()", () => {
        function requestWithAuthorization(value: string | null): HttpRequest
        {
            const headers: Record<string, string> = {};
            if (value !== null)
            {
                headers["Authorization"] = value;
            }
            return testRequest(new Request("https://voltis.test/resource", { headers: headers }));
        }

        test("extracts the token from a well-formed Bearer credential", () => {
            expect(requestWithAuthorization("Bearer abc123").bearerToken()).toBe("abc123");
        });

        test("returns a realistic JWT intact", () => {
            const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

            expect(requestWithAuthorization(`Bearer ${jwt}`).bearerToken()).toBe(jwt);
        });

        test("matches the Bearer scheme case-insensitively (RFC 7235)", () => {
            expect(requestWithAuthorization("bearer abc").bearerToken()).toBe("abc");
            expect(requestWithAuthorization("BEARER abc").bearerToken()).toBe("abc");
            expect(requestWithAuthorization("BeArEr abc").bearerToken()).toBe("abc");
        });

        test("tolerates multiple spaces between the scheme and the token", () => {
            expect(requestWithAuthorization("Bearer    abc").bearerToken()).toBe("abc");
        });

        test("tolerates surrounding whitespace on the header value", () => {
            expect(requestWithAuthorization("   Bearer abc   ").bearerToken()).toBe("abc");
        });

        test("returns null when the Authorization header is absent", () => {
            expect(requestWithAuthorization(null).bearerToken()).toBeNull();
        });

        test("returns null for a non-Bearer scheme — rejected by the scheme check, not the no-space path", () => {
            // A Basic credential has a space and a value, so it reaches and is
            // rejected by the scheme check — a different branch from the no-space
            // path a bare `Bearer` takes. Deleting the scheme check would let the
            // base64 credential through, so this pins that branch specifically.
            expect(requestWithAuthorization("Basic dXNlcjpwYXNz").bearerToken()).toBeNull();
        });

        test("returns null for a bare Bearer scheme with no token, with or without trailing whitespace", () => {
            // No space after the scheme means no token. The leading trim strips
            // any trailing whitespace first, so it can never masquerade as an
            // empty-string token — the function returns null, never "".
            expect(requestWithAuthorization("Bearer").bearerToken()).toBeNull();
            expect(requestWithAuthorization("Bearer ").bearerToken()).toBeNull();
            expect(requestWithAuthorization("Bearer   ").bearerToken()).toBeNull();
        });
    });

    describe("header() — header-value type-domain robustness probes", () => {
        // `header(name)` is a thin pass-through to the underlying Fetch
        // `Headers.get(name)`. These probes characterise how that seam behaves
        // for the awkward corners of the string domain (non-ASCII, multi-byte,
        // very long, mixed casing). The HTTP field-value grammar (RFC 9110
        // §5.5) only admits single-byte VCHARs / obs-text, so the WHATWG Fetch
        // `Headers` object rejects any value carrying a code point outside that
        // byte range at CONSTRUCTION time — the corruption can never reach
        // `header()`. The probes pin both halves of that contract: what the
        // platform refuses to build, and what survives byte-for-byte once built.

        function requestWithHeaderValue(name: string, value: string): HttpRequest
        {
            return testRequest(new Request("https://voltis.test/resource", {
                method:  "GET",
                headers: { [name]: value },
            }));
        }

        test("an emoji / surrogate-pair header value is rejected by the Fetch layer at construction, never silently corrupted by header()", () => {
            // "🙂" is a surrogate pair (two UTF-16 units, code point U+1F642)
            // outside the single-byte field-value range, so a request carrying
            // it cannot be constructed. The framework's guarantee here is the
            // safe one: such a value never reaches `header()` as a corrupted /
            // truncated string — the request fails to build instead.
            const emojiValue = "session-🙂-token";

            expect("🙂".length).toBe(2);
            expect(() => requestWithHeaderValue("X-Emoji", emojiValue)).toThrow(TypeError);
        });

        test("a combining-mark value whose mark is a multi-byte code point is likewise rejected at construction", () => {
            // "café" here is "cafe" + U+0301 COMBINING ACUTE ACCENT — four base
            // characters plus a combining mark (string length 5). U+0301 is
            // above the single-byte range, so the Fetch layer refuses the value
            // for the same reason as the emoji case, before `header()` is ever
            // consulted.
            const combiningValue = "café";

            expect(combiningValue.length).toBe(5);
            expect(() => requestWithHeaderValue("X-Combining", combiningValue)).toThrow(TypeError);
        });

        test("a precomposed single-byte accented value (é, U+00E9) IS valid and is preserved byte-for-byte through header()", () => {
            // The precomposed "é" (U+00E9) sits inside the single-byte obs-text
            // range the field-value grammar tolerates, so — unlike its
            // decomposed combining-mark sibling above — it is a legal header
            // value and must survive the round trip unchanged. This is the
            // boundary case that proves the rejection above is about byte width,
            // not about "accents" generally.
            const precomposedValue = "café";

            expect(precomposedValue.length).toBe(4);

            const request = requestWithHeaderValue("X-Precomposed", precomposedValue);

            expect(request.header("X-Precomposed")).toBe(precomposedValue);
        });

        test("a multi-kilobyte header value is preserved intact through header() with no truncation", () => {
            // Long but byte-safe values (large bearer tokens, signed cookies,
            // forwarded chains) must pass through untouched. An 8 KB ASCII value
            // exercises the no-silent-truncation contract — the read-back must
            // equal the input exactly, length included.
            const longValue = "x".repeat(8192);

            const request = requestWithHeaderValue("X-Long", longValue);

            const readBack = request.header("X-Long");
            expect(readBack).toBe(longValue);
            expect(readBack?.length).toBe(8192);
        });

        test("header name lookup is case-insensitive: a value stored under x-foo is reachable via header(\"X-Foo\")", () => {
            // Field names are case-insensitive (RFC 9110 §5.1) and the Fetch
            // `Headers` object lower-cases on store, so a caller may use whatever
            // casing reads best at the call site and still hit the same value.
            const request = requestWithHeaderValue("x-foo", "stored-under-lowercase");

            expect(request.header("X-Foo")).toBe("stored-under-lowercase");
            expect(request.header("X-FOO")).toBe("stored-under-lowercase");
            expect(request.header("x-foo")).toBe("stored-under-lowercase");
        });

        test("hasHeader mirrors header() case-insensitivity and reports false for an absent name", () => {
            const request = requestWithHeaderValue("x-foo", "present");

            expect(request.hasHeader("X-Foo")).toBe(true);
            expect(request.hasHeader("X-Absent")).toBe(false);
        });
    });

    describe("bracket-key expansion threading", () => {
        // The ONLY thing this block proves is construction-injection: the single
        // BracketKeyExpander handed to an HttpRequest at construction reaches BOTH
        // input surfaces — the query getter (QueryInputs) AND the body getter
        // (BodyInputs). The accessor/grammar behaviour of each surface, and the
        // engine's own expansion matrix, are owned by their respective suites and
        // are deliberately NOT re-tested here. What is load-bearing here, and
        // nowhere else, is that one injected instance governs both surfaces.

        // A request carrying BOTH a bracket-notation query string AND a
        // bracket-notation form body, so a single construction exercises both
        // getters against the same injected expander. The form body is
        // `application/x-www-form-urlencoded` (the encoding BodyInputs treats as a
        // "form" view and runs through the expander).
        function nestedQueryAndBodyRequest(inputExpander?: BracketKeyExpander): HttpRequest
        {
            return testRequest(
                new Request("https://voltis.test/items?filter[status]=active", {
                    method:  "POST",
                    headers: { "Content-Type": "application/x-www-form-urlencoded" },
                    body:    "user[name]=Ada",
                }),
                inputExpander === undefined ? {} : { inputExpander: inputExpander }
            );
        }

        test("the injected expander reaches BOTH surfaces — query and body are each nested via the same instance", async () => {
            // With a normal expander, `filter[status]` on the query and
            // `user[name]` on the form body both expand to nested objects. Seeing
            // expansion on each surface from one construction is the proof that the
            // request threads its injected expander to both the QueryInputs and the
            // BodyInputs it builds — not that either surface's grammar is correct
            // (that is owned elsewhere).
            const request = nestedQueryAndBodyRequest();

            expect(request.query.get("filter")).toEqual({ status: "active" });
            expect(await request.body.all()).toEqual({ user: { name: "Ada" } });
        });

        test("Regression: one custom-limit expander instance governs both surfaces — a maxDepth that rejects the query also rejects the body", async () => {
            // The load-bearing threading proof. A SINGLE expander built with
            // maxDepth 1 is injected; both the 2-segment query key
            // (`filter[status]`) and the 2-segment form key (`user[name]`) breach
            // that one limit. If the request threaded a different (or default)
            // expander into either getter, that surface would NOT reject — so the
            // fact that BOTH reject with the same configured limit pins that the
            // identical injected instance reaches both. The rejection is pinned to
            // the expansion path (not some other 400) by asserting
            // MalformedInputException specifically, and the surface-specific message
            // wording confirms each rejection came from its own surface rather than
            // one surface's failure masquerading as the other's.
            const tinyLimitExpander = new BracketKeyExpander({ maxDepth: 1 });
            const request = nestedQueryAndBodyRequest(tinyLimitExpander);

            let queryError: unknown = null;
            try
            {
                request.query.get("filter");
            }
            catch (error)
            {
                queryError = error;
            }

            expect(queryError).toBeInstanceOf(MalformedInputException);
            if (queryError instanceof MalformedInputException)
            {
                expect(queryError.code).toBe("malformed_input");
                expect(queryError.message).toContain("The request query could not be expanded");
            }

            let bodyError: unknown = null;
            try
            {
                await request.body.all();
            }
            catch (error)
            {
                bodyError = error;
            }

            expect(bodyError).toBeInstanceOf(MalformedInputException);
            if (bodyError instanceof MalformedInputException)
            {
                expect(bodyError.code).toBe("malformed_input");
                expect(bodyError.message).toContain("The request body could not be expanded");
            }
        });
    });

    describe("bodyStream() — the streamed reading mode on the request surface", () => {
        // A POST whose body arrives as a pull-per-read stream of the given
        // text chunks — the chunked-transfer shape bodyStream() relays.
        function chunkedStreamRequest(chunks: readonly string[]): HttpRequest
        {
            const encoder = new TextEncoder();
            let index = 0;

            return testRequest(new Request("https://voltis.test/uploads", {
                method: "POST",
                body: new ReadableStream<Uint8Array>(
                    {
                        pull: function(controller): void
                        {
                            if (index >= chunks.length)
                            {
                                controller.close();
                                return;
                            }

                            controller.enqueue(encoder.encode(chunks[index] as string));
                            index += 1;
                        },
                    },
                    { highWaterMark: 0 }
                ),
            }));
        }

        test("bodyStream() consumes the request body chunk by chunk with boundaries preserved", async () => {
            const request = chunkedStreamRequest(["part-one-", "part-two"]);
            const decoder = new TextDecoder();
            const received: string[] = [];

            // Capped drain: a stream that never ends fails the test loudly
            // instead of stalling the runner (the engine suite's pattern).
            for await (const chunk of request.bodyStream())
            {
                received.push(decoder.decode(chunk));

                if (received.length > 64)
                {
                    throw new Error("The stream did not complete within 64 reads.");
                }
            }

            expect(received).toEqual(["part-one-", "part-two"]);
        });

        test("a buffered accessor after bodyStream() refuses with RequestBodyAlreadyStreamedError, and a second bodyStream() refuses too", async () => {
            const request = chunkedStreamRequest(["claimed"]);
            request.bodyStream();

            let jsonFailure: unknown = null;
            try
            {
                await request.json();
            }
            catch (error)
            {
                jsonFailure = error;
            }

            expect(jsonFailure).toBeInstanceOf(RequestBodyAlreadyStreamedError);
            expect(() => request.bodyStream()).toThrow(RequestBodyAlreadyStreamedError);
        });

        test("bodyStream() after a buffered read refuses with RequestBodyAlreadyBufferedError", async () => {
            const request = jsonRequest(JSON.stringify({ title: "Standup" }));

            await request.json();

            expect(() => request.bodyStream()).toThrow(RequestBodyAlreadyBufferedError);
        });

        test("validate() refuses after bodyStream() — the snapshot cannot quietly validate a body that streamed past it", async () => {
            const request = chunkedStreamRequest(["{\"title\":\"Standup\"}"]);
            request.bodyStream();

            let caught: unknown = null;
            try
            {
                await request.validate(EchoTitleRequest);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(RequestBodyAlreadyStreamedError);
            expect((caught as RequestBodyAlreadyStreamedError).message).toContain("snapshot the request body for validation");
        });

        test("even a bodiless request refuses validate() after bodyStream() — the bodiless empty-snapshot path honours the mode contract", async () => {
            // Without the guard on the bodiless branch, validate() would
            // quietly validate {} against the schema and report field errors
            // as if the (streamed) body had been empty — a green-for-the-
            // wrong-reason outcome the mode contract exists to prevent.
            const request = testRequest(new Request("https://voltis.test/uploads", { method: "GET" }));
            request.bodyStream();

            let caught: unknown = null;
            try
            {
                await request.validate(EchoTitleRequest);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(RequestBodyAlreadyStreamedError);
        });

        test("a source failure while streaming aborts request.signal with the client-disconnect reason — the read and the signal agree", async () => {
            const failingBody = new ReadableStream<Uint8Array>(
                {
                    pull: function(controller): void
                    {
                        controller.error(new Error("socket vanished"));
                    },
                },
                { highWaterMark: 0 }
            );
            const request = testRequest(new Request("https://voltis.test/uploads", {
                method: "POST",
                body: failingBody,
            }));

            let caught: unknown = null;
            try
            {
                for await (const _ of request.bodyStream()) { /* consume */ }
            }
            catch (error)
            {
                caught = error;
            }

            expect(request.signal.aborted).toBe(true);
            expect(caught).toBe(request.signal.reason);
            expect((caught as DOMException).message).toContain("client disconnected");
        });
    });
});
