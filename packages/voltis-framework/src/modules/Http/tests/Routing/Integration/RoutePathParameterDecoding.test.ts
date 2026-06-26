import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { MalformedRouteParameterException } from "@voltis/modules/Http/Exceptions/MalformedRouteParameterException";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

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

const noopHandler = ((): any => undefined) as RouteHandler;

function buildCompiledRouter(): Router
{
    const router = new Router();

    router.get("/users/:id", noopHandler).name("users.show");
    router.get("/archive/:year/:slug", noopHandler).name("archive.show");
    router.get("/assets/*", noopHandler).name("assets.show");
    router.get("/files/**", noopHandler).name("files.show");

    return router.compile();
}

function resolveParams(path: string): Record<string, string>
{
    const router = buildCompiledRouter();
    const context = Context.create(new Request(`https://voltis.test${path}`));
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

        test("a percent-encoded slash (%2F) decodes to a literal slash inside the single segment", () => {
            // %2F stays one segment for matching (no fake boundary), then decodes
            // to "/" for the handler — a literal slash within the id value.
            expect(resolveParams("/users/a%2Fb").id).toBe("a/b");
        });

        test("an already-decoded ASCII value is returned unchanged (the no-% fast path)", () => {
            expect(resolveParams("/users/plain-id-42").id).toBe("plain-id-42");
        });

        test("each of several params on one route is decoded independently", () => {
            const params = resolveParams("/archive/2024/hello%20world");

            expect(params.year).toBe("2024");
            expect(params.slug).toBe("hello world");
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
            const context = Context.create(new Request(`https://voltis.test${malformedPath}`));

            expect(() => router.resolve(context)).toThrow(MalformedRouteParameterException);
        });

        test("the exception is a 400 naming the offending parameter, preserving the URIError as cause, and NOT echoing the raw bytes", () => {
            const router = buildCompiledRouter();
            const context = Context.create(new Request("https://voltis.test/users/%ZZ"));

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
            const context = Context.create(new Request("https://voltis.test/files/ok/%E0%A4"));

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
});
