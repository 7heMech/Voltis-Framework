import { describe, expect, test } from "bun:test";

import { InvalidHttpDateError } from "voltis/datetime";
import { Context } from "@voltis/modules/Http/Context";
import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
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

function jsonRequest(body: string, contentType: string | null = "application/json"): HttpRequest
{
    const headers: Record<string, string> = {};
    if (contentType !== null)
    {
        headers["Content-Type"] = contentType;
    }
    return HttpRequest.fromBunRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: headers,
        body:    body,
    }));
}

describe("HttpRequest", () => {
    describe("ip getter", () => {
        test("returns null when no remote IP is supplied at construction (default test scenario)", () => {
            // Tests typically build requests without a real socket — the IP
            // must be `null`, not undefined or an empty string. Callers that
            // include the IP in log output rely on `null` to skip the field.
            const request = HttpRequest.fromBunRequest(new Request("https://voltis.test/users"));

            expect(request.ip).toBeNull();
        });

        test("returns the explicit remote IP when one is supplied via fromBunRequest", () => {
            // Production sets the IP at the server level via
            // `server.requestIP(request).address` — verify the value flows
            // through without modification.
            const request = HttpRequest.fromBunRequest(
                new Request("https://voltis.test/users"),
                "203.0.113.42"
            );

            expect(request.ip).toBe("203.0.113.42");
        });

        test("returns the IPv6 address verbatim — no normalisation", () => {
            // We do not coerce, lowercase, or strip brackets. Whatever Bun
            // gives us is what callers see.
            const request = HttpRequest.fromBunRequest(
                new Request("https://voltis.test/x"),
                "2001:db8::1"
            );

            expect(request.ip).toBe("2001:db8::1");
        });

        test("Context.create threads the remote IP through to request.ip", () => {
            // The HttpServer hands the IP to Context.create, which constructs
            // the HttpRequest. This integration check confirms the chain is
            // intact without spinning up a real Bun server.
            const context = Context.create(new Request("https://voltis.test/orders"), "198.51.100.7");

            expect(context.request.ip).toBe("198.51.100.7");
        });

        test("Context.create defaults the remote IP to null when omitted", () => {
            const context = Context.create(new Request("https://voltis.test/orders"));

            expect(context.request.ip).toBeNull();
        });

        test("Context.create accepts an explicit null remoteIp parameter without altering behaviour", () => {
            const context = Context.create(new Request("https://voltis.test/orders"), null);

            expect(context.request.ip).toBeNull();
        });
    });

    describe("validate() body parsing", () => {
        // Regression: `HttpRequest.validate()` previously delegated straight
        // to `this.json()` without any try/catch and without checking
        // Content-Type. A malformed JSON body (or any non-JSON body sent to
        // a JSON endpoint) caused `JSON.parse` to throw a `SyntaxError`
        // synchronously inside `validate()`, escape the validation
        // pipeline, and land in `DefaultExceptionHandler` as an unclaimed
        // exception → 500 Internal Server Error. That hid a clear 400-class
        // client error behind a generic server-error response. The fix
        // introduces `MalformedBodyException` (HTTP 400) and pre-checks the
        // Content-Type so a non-JSON request never reaches the JSON parser
        // in the first place.

        test("a well-formed JSON body with the correct Content-Type validates successfully", async () => {
            const request = jsonRequest(JSON.stringify({ title: "Standup" }));

            const validated = await request.validate(EchoTitleRequest);

            expect(validated).toEqual({ title: "Standup" });
        });

        test("a malformed JSON body raises MalformedBodyException with status 400 and the SyntaxError preserved as cause", async () => {
            // The exact regression: pre-fix this threw a SyntaxError that
            // escaped as a 500. Post-fix it surfaces as MalformedBodyException
            // — HTTP 400, `code: 'malformed_body'`, original parser error
            // preserved on `cause` for diagnostics.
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

        test("an empty body with a JSON Content-Type also surfaces as MalformedBodyException, not a 500", async () => {
            // `HttpRequestBody.parseJson` throws for empty bodies because
            // an empty string is not a valid JSON document. That throw
            // used to escape as a 500 — the fix routes it through the
            // same MalformedBodyException path.
            const request = HttpRequest.fromBunRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "application/json", "Content-Length": "0" },
                // Bun's Request constructor treats an empty string body
                // the same as no body; we therefore force `hasBody` to be
                // true by sending whitespace only, which still fails JSON
                // parsing for the same reason.
                body:    " ",
            }));

            await expect(request.validate(EchoTitleRequest)).rejects.toBeInstanceOf(MalformedBodyException);
        });

        test("a non-JSON Content-Type raises MalformedBodyException before the body is parsed", async () => {
            // The Content-Type guard: previously a form-encoded body sent
            // to a JSON endpoint blew up inside `JSON.parse` (since the
            // first character was `f` from `field=value`). Post-fix it
            // fails earlier with a 400 and an actionable message naming
            // the rejected media type.
            const request = jsonRequest("title=Standup", "application/x-www-form-urlencoded");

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
                expect(caught.message).toContain("application/x-www-form-urlencoded");
            }
        });

        test("a multipart/form-data Content-Type is rejected by the same guard", async () => {
            // Same scenario as above with the other common form encoding —
            // pinned separately so a future refactor that special-cases
            // only one of the two would be caught.
            const request = jsonRequest("--boundary\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nx\r\n--boundary--", "multipart/form-data; boundary=boundary");

            await expect(request.validate(EchoTitleRequest)).rejects.toBeInstanceOf(MalformedBodyException);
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
            const request = HttpRequest.fromBunRequest(new Request("https://voltis.test/items", { method: "GET" }));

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
            return HttpRequest.fromBunRequest(new Request("https://voltis.test/resource", {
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
            const request = HttpRequest.fromBunRequest(new Request("https://voltis.test/resource", {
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
});
