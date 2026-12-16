import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { MalformedRouteParameterException } from "#voltis/modules/Http/Exceptions/MalformedRouteParameterException";
import { UnsafeRouteParameterException } from "#voltis/modules/Http/Exceptions/UnsafeRouteParameterException";
import type { RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Integration coverage for path-parameter URL-DECODING. The router exposes route
 * params DECODED on `request.params`, so a handler receives the logical value
 * ("José"), not the percent-encoded wire form ("Jos%C3%A9"). Decoding happens
 * once, post-match, in `materialiseMatchedRouteParameters` — these tests drive
 * the real public path (build a Router, compile, `Context.create` +
 * `router.resolve`) and read `context.request.params`, exactly what a handler
 * sees mid-request.
 *
 * The negative half: a param whose raw value is not valid percent-encoded UTF-8
 * is malformed CLIENT input, rejected loud as {@link MalformedRouteParameterException}
 * (400) from `resolve` — never silently repaired to `U+FFFD`, never an opaque 500
 * from an uncaught `URIError`.
 *
 * Constraint validation is deliberately NOT exercised here: it runs in the
 * matcher against the RAW encoded segment (a separation owned by the matcher
 * suites). This file is purely about how a MATCHED param is exposed.
 */

const noopHandler = (() => undefined) as unknown as RouteHandler;

function buildCompiledRouter(): Router
{
    const router = new Router();

    router.get("/users/:id", noopHandler).name("users.show");
    router.get("/archive/:year/:slug", noopHandler).name("archive.show");
    router.get("/assets/*", noopHandler).name("assets.show");
    router.get("/files/**", noopHandler).name("files.show");

    // Escape-hatch routes for the encoded-slash opt-in: one via the per-route
    // builder method, one via the group option.
    router.get("/raw/:key", noopHandler).name("raw.show").allowEncodedSlashes();
    router.group({ prefix: "/proxy", allowEncodedSlashes: true }, (group) => {
        group.get("/:target", noopHandler).name("proxy.show");
    });

    return router.compile(createTestServiceContainer());
}

function resolveExpectingThrow(path: string): unknown
{
    const router = buildCompiledRouter();
    const context = testContext(new Request(`https://voltis.test${path}`));

    try
    {
        router.resolve(context);
    }
    catch (error)
    {
        return error;
    }

    throw new Error(`expected '${path}' to be rejected, but resolve() did not throw`);
}

function resolveParams(path: string): Record<string, string>
{
    const router = buildCompiledRouter();
    const context = testContext(new Request(`https://voltis.test${path}`));
    const resolveResult = router.resolve(context);

    if (resolveResult.status !== "matched")
    {
        throw new Error(`expected '${path}' to match a route, got status '${resolveResult.status}'`);
    }

    return context.request.params as Record<string, string>;
}

describe("Path parameter URL-decoding (request.params)", () => {

    describe("a matched param is exposed DECODED, not as the raw wire form", () => {

        test("a percent-encoded space (%20) decodes to a space", () => {
            expect(resolveParams("/users/a%20b").id).toBe("a b");
        });

        test("a percent-encoded non-ASCII value decodes from UTF-8 to its logical characters", () => {
            // "José" travels as "Jos%C3%A9" on the wire and is handed back decoded.
            expect(resolveParams("/users/Jos%C3%A9").id).toBe("José");
        });

        test("an emoji (multi-byte UTF-8, surrogate pair) round-trips through decoding", () => {
            const smile = "🙂"; // U+1F642 SLIGHTLY SMILING FACE
            expect(smile.length).toBe(2);

            expect(resolveParams(`/users/${encodeURIComponent(smile)}`).id).toBe(smile);
        });

        test("an already-decoded ASCII value is returned unchanged (the no-% fast path)", () => {
            expect(resolveParams("/users/plain-id-42").id).toBe("plain-id-42");
        });

        test("each of several params on one route is decoded independently", () => {
            const params = resolveParams("/archive/2024/hello%20world");

            expect(params.year).toBe("2024");
            expect(params.slug).toBe("hello world");
        });

        test("decodes EXACTLY ONCE — a double-encoded slash (%252F) becomes the literal text '%2F', never an actual '/'", () => {
            // %252F → one decodeURIComponent → "%2F" (percent, '2', 'F'), NOT a
            // slash. The framework decodes once and never again, so a double-encoded
            // separator cannot smuggle a real '/' past the encoded-separator guard.
            // If this returned "a/b", the framework would be double-decoding — a
            // path-traversal regression. (A handler that re-decodes this value is
            // the classic double-decoding bug, but that is userland's to avoid.)
            expect(resolveParams("/users/a%252Fb").id).toBe("a%2Fb");
        });

        test("a triple-encoded slash (%25252F) likewise peels exactly one layer to '%252F', not a slash", () => {
            expect(resolveParams("/users/a%25252Fb").id).toBe("a%252Fb");
        });
    });

    describe("wildcard and greedy captures are decoded too", () => {

        test("a single wildcard (*) segment is decoded", () => {
            expect(resolveParams("/assets/logo%20final.png").wildcard).toBe("logo final.png");
        });

        test("a greedy (**) capture is decoded while its segment-separating slashes are preserved", () => {
            // "2024/q1 report.pdf" → "2024/q1%20report.pdf" on the wire; the path
            // separators stay literal, only the %20 decodes.
            expect(resolveParams("/files/2024/q1%20report.pdf").greedyWildcard).toBe("2024/q1 report.pdf");
        });
    });

    describe("a malformed percent-encoding is rejected loud as 400, never corrupted", () => {

        test.each([
            ["a lone percent sign", "/users/%"],
            ["an invalid hex escape", "/users/%ZZ"],
            ["a truncated multi-byte escape", "/users/%E0%A4"],
            ["an invalid UTF-8 byte sequence", "/users/%C3%28"],
        ])("rejects %s from resolve with MalformedRouteParameterException", (_label, malformedPath) => {
            const router = buildCompiledRouter();
            const context = testContext(new Request(`https://voltis.test${malformedPath}`));

            expect(() => router.resolve(context)).toThrow(MalformedRouteParameterException);
        });

        test("the exception is a 400 naming the offending parameter, preserving the URIError as cause, and NOT echoing the raw bytes", () => {
            const router = buildCompiledRouter();
            const context = testContext(new Request("https://voltis.test/users/%ZZ"));

            let caught: unknown;
            try
            {
                router.resolve(context);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedRouteParameterException);
            const malformed = caught as MalformedRouteParameterException;
            expect(malformed.statusCode).toBe(400);
            expect(malformed.code).toBe("malformed_route_parameter");
            expect(malformed.parameterName).toBe("id");
            // The original URIError is kept for server-side diagnostics …
            expect(malformed.cause).toBeInstanceOf(Error);
            // … but the unvalidated raw bytes are never reflected in the message.
            expect(malformed.message).not.toContain("%ZZ");
        });

        test("a greedy capture with a malformed escape is rejected too, naming the greedyWildcard parameter", () => {
            const router = buildCompiledRouter();
            const context = testContext(new Request("https://voltis.test/files/ok/%E0%A4"));

            let caught: unknown;
            try
            {
                router.resolve(context);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MalformedRouteParameterException);
            expect((caught as MalformedRouteParameterException).parameterName).toBe("greedyWildcard");
        });
    });

    describe("encoded path separators and control characters are rejected by default (security)", () => {

        test("a percent-encoded slash (%2F) in a single segment is rejected — the decoded '/' is the traversal / sink-confusion vector", () => {
            const caught = resolveExpectingThrow("/users/a%2Fb");

            expect(caught).toBeInstanceOf(UnsafeRouteParameterException);
            const unsafe = caught as UnsafeRouteParameterException;
            expect(unsafe.statusCode).toBe(400);
            expect(unsafe.code).toBe("unsafe_route_parameter");
            expect(unsafe.parameterName).toBe("id");
            // Names the reason category, not the raw bytes.
            expect(unsafe.message).toContain("encoded path separator");
        });

        test("an encoded backslash (%5C) is rejected the same way", () => {
            expect(resolveExpectingThrow("/users/a%5Cb")).toBeInstanceOf(UnsafeRouteParameterException);
        });

        test("an encoded traversal sequence (..%2F..%2F) is rejected — the headline footgun is closed at the boundary", () => {
            // "..%2F..%2Fetc%2Fpasswd" would decode to "../../etc/passwd"; it never
            // reaches a handler because the %2F is refused first.
            expect(resolveExpectingThrow("/files/..%2F..%2Fetc%2Fpasswd")).toBeInstanceOf(UnsafeRouteParameterException);
        });

        test("an encoded slash inside a greedy capture is rejected too, naming the greedyWildcard parameter", () => {
            const caught = resolveExpectingThrow("/files/ok/a%2Fb");

            expect(caught).toBeInstanceOf(UnsafeRouteParameterException);
            expect((caught as UnsafeRouteParameterException).parameterName).toBe("greedyWildcard");
        });

        test("a NUL (%00) in the decoded value is rejected as a control character — a distinct reason from the encoded-separator branch", () => {
            const caught = resolveExpectingThrow("/users/a%00b");

            expect(caught).toBeInstanceOf(UnsafeRouteParameterException);
            const unsafe = caught as UnsafeRouteParameterException;
            expect(unsafe.code).toBe("unsafe_route_parameter");
            expect(unsafe.parameterName).toBe("id");
            // Pins the control-character branch, not the encoded-separator one.
            expect(unsafe.message).toContain("control character");
        });

        test("an encoded newline (%0A) is rejected as a control character — closes log / response-splitting via a reflected param", () => {
            expect(resolveExpectingThrow("/users/a%0Ab")).toBeInstanceOf(UnsafeRouteParameterException);
        });
    });

    describe("the encoded-slash opt-in (.allowEncodedSlashes() route method / group option)", () => {

        test("a route that opted in via .allowEncodedSlashes() decodes %2F to a literal slash", () => {
            expect(resolveParams("/raw/a%2Fb").key).toBe("a/b");
        });

        test("a route inheriting its group's allowEncodedSlashes option also decodes %2F", () => {
            expect(resolveParams("/proxy/a%2Fb").target).toBe("a/b");
        });

        test("the opt-in allows encoded slashes ONLY — a control character is STILL rejected on an opted-in route", () => {
            // The escape hatch is deliberately narrow: opting into encoded slashes
            // never opens the door to NUL / control characters, which have no
            // legitimate use in a path segment.
            const caught = resolveExpectingThrow("/raw/a%00b");

            expect(caught).toBeInstanceOf(UnsafeRouteParameterException);
            expect((caught as UnsafeRouteParameterException).message).toContain("control character");
        });
    });
});
