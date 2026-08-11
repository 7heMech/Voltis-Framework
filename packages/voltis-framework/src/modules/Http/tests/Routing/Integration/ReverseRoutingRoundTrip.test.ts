import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { InvalidRouteParameterError } from "@voltis/modules/Http/Routing/Errors/InvalidRouteParameterError";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Reverse-routing round-trip parity: a URL the {@link UrlGenerator} produces for
 * a route must match THAT SAME route when fed back through the {@link Router}.
 *
 * The subtle half is inline `(regex)` constraints. The inbound matcher
 * ({@link DynamicRouteMatcher}) tests a constraint against the RAW, percent-
 * encoded path segment; the materialiser therefore validates the ENCODED value
 * too, so the two agree. These tests assert that agreement end-to-end — generate
 * a URL, resolve it, confirm it lands on the originating route — and the negative
 * direction: a value the materialiser rejects would have produced a URL the
 * matcher does not match either, so generation never emits a link that 404s
 * against its own route.
 *
 * Generation uses the relative form ({ absolute: false }) and resolution matches
 * on the path, so the host is irrelevant; a fixed loopback host is used purely to
 * satisfy the WHATWG URL parser.
 */

const RESOLVE_HOST = "https://voltis.test";

function buildCompiledRouter(): Router
{
    const router = new Router();
    const inertHandler = (): HttpResponse => new HttpResponse();

    // A constrained param (lowercase-alphanumeric only) and an unconstrained one.
    router.get("/files/:name([a-z0-9]+)", inertHandler).name("files.show");
    router.get("/docs/:slug", inertHandler).name("docs.show");

    return router.compile(createTestServiceContainer());
}

function buildUrlGenerator(router: Router): UrlGenerator
{
    return new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        () => RESOLVE_HOST
    );
}

/**
 * Resolve a relative path-and-query through a freshly compiled router and report
 * the matched route's name (null when nothing matched) — the inbound view of a
 * generated URL.
 */
function resolveRouteName(relativeUrl: string): string | null
{
    const router = buildCompiledRouter();
    const context = testContext(new Request(`${RESOLVE_HOST}${relativeUrl}`));
    const resolveResult = router.resolve(context);

    if (resolveResult.status !== "matched")
    {
        return null;
    }

    return context.request.route?.name ?? null;
}

describe("Reverse-routing round-trip (generate → match) parity", () => {

    describe("a generated URL matches the route it was generated for", () => {

        test("an unconstrained named route round-trips: generate then resolve lands on the same route", () => {
            const urls = buildUrlGenerator(buildCompiledRouter());
            const generated = urls.route("docs.show", { slug: "getting-started" }, { absolute: false });

            expect(generated).toBe("/docs/getting-started");
            expect(resolveRouteName(generated)).toBe("docs.show");
        });

        test("a CONSTRAINED named route round-trips for a value that satisfies the constraint", () => {
            const urls = buildUrlGenerator(buildCompiledRouter());
            const generated = urls.route("files.show", { name: "report9" }, { absolute: false });

            expect(generated).toBe("/files/report9");
            expect(resolveRouteName(generated)).toBe("files.show");
        });

        test("a value needing percent-encoding round-trips FULLY — generate then match yields the original DECODED value", () => {
            // The complete inverse property: route({ slug: "a b" }) encodes to
            // "/docs/a%20b"; resolving that URL matches docs.show AND exposes the
            // param decoded back to "a b". Generation and matching are exact
            // inverses — encode on the way out, decode on the way in.
            const urls = buildUrlGenerator(buildCompiledRouter());
            const generated = urls.route("docs.show", { slug: "a b" }, { absolute: false });

            expect(generated).toBe("/docs/a%20b");

            const router = buildCompiledRouter();
            const context = testContext(new Request(`${RESOLVE_HOST}${generated}`));
            const resolveResult = router.resolve(context);

            expect(resolveResult.status).toBe("matched");
            expect(context.request.route?.name).toBe("docs.show");
            expect(context.request.params.slug).toBe("a b");
        });
    });

    describe("the parity guarantee: a value the materialiser rejects would not have matched inbound either", () => {

        test("a value whose ENCODED form fails the constraint is rejected at generation — and the URL it would have produced does not match the route inbound", () => {
            // "réport" → encodeURIComponent → "r%C3%A9port". The materialiser tests
            // that encoded form against [a-z0-9]+ and rejects it (uppercase hex + %).
            const urls = buildUrlGenerator(buildCompiledRouter());

            expect(() => urls.route("files.show", { name: "réport" })).toThrow(InvalidRouteParameterError);

            // Confirm the rejection is justified: the URL the materialiser WOULD
            // have emitted (had it validated the raw value) does not match files.show
            // inbound — so generation correctly refused to mint a self-404ing link.
            const wouldBeUrl = `/files/${encodeURIComponent("réport")}`;
            expect(wouldBeUrl).toBe("/files/r%C3%A9port");
            expect(resolveRouteName(wouldBeUrl)).not.toBe("files.show");
        });

        test("a value with a space is rejected on the constrained route — its %20 segment would not match [a-z0-9]+ inbound", () => {
            const urls = buildUrlGenerator(buildCompiledRouter());

            expect(() => urls.route("files.show", { name: "a b" })).toThrow(InvalidRouteParameterError);
            expect(resolveRouteName("/files/a%20b")).not.toBe("files.show");
        });
    });
});
