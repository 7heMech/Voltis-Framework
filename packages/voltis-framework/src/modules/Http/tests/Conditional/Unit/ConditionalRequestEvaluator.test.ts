import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Instant } from "voltis/datetime";
import { ConditionalRequestEvaluator } from "@voltis/modules/Http/Conditional/ConditionalRequestEvaluator";
import { HttpRequest } from "@voltis/modules/Http/HttpRequest";

function requestWith(method: string, headers: Record<string, string> = {}): HttpRequest
{
    return testRequest(
        new Request("https://voltis.test/resource", { method: method, headers: headers })
    );
}

// A representative resource timestamp and its neighbours one minute either side,
// rendered as the IMF-fixdate strings the headers actually carry on the wire.
const RESOURCE_HTTP_DATE = Instant.fromIso("2024-06-15T12:00:00Z").toHttpDate();
const ONE_MINUTE_LATER = Instant.fromIso("2024-06-15T12:01:00Z").toHttpDate();
const ONE_MINUTE_EARLIER = Instant.fromIso("2024-06-15T11:59:00Z").toHttpDate();

describe("ConditionalRequestEvaluator", () =>
{
    describe("method guard", () =>
    {
        test("a non-GET/HEAD method is never a 304, even with a matching validator", () =>
        {
            // Cache validation (304) is for safe retrieval. A POST carrying
            // If-None-Match is a write precondition (412 territory), not ours.
            const request = requestWith("POST", { "If-None-Match": "\"v1\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"v1\"", null)).toBe(false);
        });

        test("HEAD is cache-validated just like GET", () =>
        {
            const request = requestWith("HEAD", { "If-None-Match": "\"v1\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"v1\"", null)).toBe(true);
        });
    });

    describe("If-None-Match", () =>
    {
        test("`*` matches when the server currently holds a representation (has an ETag)", () =>
        {
            const request = requestWith("GET", { "If-None-Match": "*" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"v1\"", null)).toBe(true);
        });

        test("`*` does NOT match when there is no current ETag", () =>
        {
            const request = requestWith("GET", { "If-None-Match": "*" });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, null)).toBe(false);
        });

        test("an exact ETag match yields not-modified", () =>
        {
            const request = requestWith("GET", { "If-None-Match": "\"v1\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"v1\"", null)).toBe(true);
        });

        test("a weak request validator matches a strong response ETag (weak comparison)", () =>
        {
            // RFC 9110 §13.1.2 mandates weak comparison for If-None-Match, so
            // W/"v1" matches "v1".
            const request = requestWith("GET", { "If-None-Match": "W/\"v1\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"v1\"", null)).toBe(true);
        });

        test("a match anywhere in a list yields not-modified", () =>
        {
            const request = requestWith("GET", { "If-None-Match": "\"x\", \"v1\", \"y\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"v1\"", null)).toBe(true);
        });

        test("no matching tag in the list yields modified", () =>
        {
            const request = requestWith("GET", { "If-None-Match": "\"x\", \"y\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"v1\"", null)).toBe(false);
        });

        test("If-None-Match present but the response has no ETag yields modified", () =>
        {
            const request = requestWith("GET", { "If-None-Match": "\"v1\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, null)).toBe(false);
        });

        test("a non-null but unparseable response ETag is treated as no match (graceful degradation)", () =>
        {
            // The validator string comes from a header userland can set directly
            // (e.g. response.setHeader("ETag", "garbage")). An unparseable value
            // must degrade to "modified" rather than crash the evaluator.
            const request = requestWith("GET", { "If-None-Match": "\"v1\"" });

            expect(new ConditionalRequestEvaluator(request).isNotModified("not-a-valid-etag", null)).toBe(false);
        });
    });

    describe("If-Modified-Since", () =>
    {
        test("not-modified when Last-Modified equals the client's date", () =>
        {
            const request = requestWith("GET", { "If-Modified-Since": RESOURCE_HTTP_DATE });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, RESOURCE_HTTP_DATE)).toBe(true);
        });

        test("not-modified when Last-Modified is earlier than the client's date", () =>
        {
            const request = requestWith("GET", { "If-Modified-Since": RESOURCE_HTTP_DATE });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, ONE_MINUTE_EARLIER)).toBe(true);
        });

        test("modified when Last-Modified is later than the client's date", () =>
        {
            const request = requestWith("GET", { "If-Modified-Since": RESOURCE_HTTP_DATE });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, ONE_MINUTE_LATER)).toBe(false);
        });

        test("a malformed If-Modified-Since is ignored (treated as not present)", () =>
        {
            // RFC 9110 §13.1.3: a recipient ignores an If-Modified-Since whose
            // value is not a valid HTTP-date. Ignored -> no 304.
            const request = requestWith("GET", { "If-Modified-Since": "not-a-date" });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, RESOURCE_HTTP_DATE)).toBe(false);
        });

        test("no 304 when the response carries no Last-Modified to compare against", () =>
        {
            const request = requestWith("GET", { "If-Modified-Since": RESOURCE_HTTP_DATE });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, null)).toBe(false);
        });

        test("a non-null but unparseable Last-Modified is treated as no match (graceful degradation)", () =>
        {
            // A malformed stored Last-Modified (again, userland-settable) cannot
            // be compared, so it degrades to "modified" rather than throwing.
            const request = requestWith("GET", { "If-Modified-Since": RESOURCE_HTTP_DATE });

            expect(new ConditionalRequestEvaluator(request).isNotModified(null, "definitely-not-a-date")).toBe(false);
        });
    });

    describe("precedence (RFC 9110 §13.2.2)", () =>
    {
        test("If-None-Match wins: a non-matching ETag yields modified even when If-Modified-Since would match", () =>
        {
            // The decisive precedence pin. The date branch WOULD return
            // not-modified (the resource is unchanged since the client's copy),
            // but because If-None-Match is present and does not match, the date is
            // never consulted and the result is false. If this flips to true, the
            // evaluator wrongly fell through to the If-Modified-Since branch.
            const request = requestWith("GET", {
                "If-None-Match": "\"different\"",
                "If-Modified-Since": RESOURCE_HTTP_DATE,
            });

            expect(new ConditionalRequestEvaluator(request).isNotModified("\"current\"", RESOURCE_HTTP_DATE))
                .toBe(false);
        });
    });
});
