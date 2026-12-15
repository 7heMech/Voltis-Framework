import { describe, expect, spyOn, test } from "bun:test";
import { CorsMiddleware } from "#voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { HttpKernel } from "#voltis/modules/Http/HttpKernel";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { SameOriginPath } from "#voltis/modules/Http/Url/SameOriginPath";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

/**
 * The trailing-slash redirect, through the real HttpKernel and through a
 * CORS preflight, never answers with another site's address. The router
 * answers a matched path that ends in `/` with a `308` to the same path
 * without it, and a path that starts with `//` would make that `Location`
 * a protocol-relative address: `GET //evil.example/` answered with
 * `Location: //evil.example` sends a browser to another site from a link
 * on the app's own domain. An empty segment now matches no route, so such
 * a path answers `404`, and the redirect's `Location` is built through
 * `SameOriginPath` as every other redirect is. The ordinary redirect, to
 * the path without its slash, is pinned beside them. The same paths over
 * a real socket, which a client library cannot rewrite, are pinned in
 * `tests/Feature/Http/TrailingSlashRedirect.feature.test.ts`.
 */

/** The routes an app at risk registers: two dynamic first segments, or a greedy route at the root. */
type RouteShape = "two-parameters" | "greedy-root";

type RecordedHandlerCalls = { readonly parameters: Array<Readonly<Record<string, unknown>>> };

function kernelWithRoutes(routeShape: RouteShape, withCors: boolean = false): { httpKernel: HttpKernel; calls: RecordedHandlerCalls }
{
    const router = new Router();
    const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
    const corsRequestProcessor = new CorsRequestProcessor();
    const calls: RecordedHandlerCalls = { parameters: [] };

    if (withCors)
    {
        middlewareGlobalRegistry.registerBeforeMiddleware(new CorsMiddleware(corsRequestProcessor));
        corsRequestProcessor.configureGlobalPolicy({ origins: ["https://frontend.voltis.test"], methods: "*", headers: "*" });
    }

    router.get("/about", (context) =>
    {
        return context.response.text("about");
    });
    router.get("/users/:id/edit", (context) =>
    {
        calls.parameters.push({ ...context.request.params });

        return context.response.text("edit");
    });

    if (routeShape === "two-parameters")
    {
        router.get("/:owner/:project", (context) =>
        {
            calls.parameters.push({ ...context.request.params });

            return context.response.text("project");
        });
    }
    else
    {
        router.get("/**", (context) =>
        {
            calls.parameters.push({ ...context.request.params });

            return context.response.text("anything");
        });
    }

    router.compile(createTestServiceContainer());

    return {
        httpKernel: withCors
            ? createTestHttpKernel(router, middlewareGlobalRegistry, corsRequestProcessor)
            : createTestHttpKernel(router, middlewareGlobalRegistry),
        calls: calls,
    };
}

describe("the trailing-slash redirect never sends a browser to another site (integration)", () =>
{
    describe("a path that starts with two slashes", () =>
    {
        test("against two parameters at the start of a route, it answers 404 with no Location, and the handler never runs", async () =>
        {
            const { httpKernel, calls } = kernelWithRoutes("two-parameters");
            const response = await httpKernel.handle(createRequestContext("//evil.example/"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.get("Location")).toBeNull();
            expect(calls.parameters).toEqual([]);
        });

        test("with a query string, it answers 404 with no Location", async () =>
        {
            const { httpKernel } = kernelWithRoutes("two-parameters");
            const response = await httpKernel.handle(createRequestContext("//evil.example/?x=1"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.get("Location")).toBeNull();
        });

        test("written with a backslash, which the URL parser turns into a second slash, it answers 404 with no Location", async () =>
        {
            const { httpKernel } = kernelWithRoutes("two-parameters");
            const context = createRequestContext("/\\evil.example/");

            // The parser has already rewritten it, as a browser and Bun do.
            expect(context.request.url.path).toBe("//evil.example/");

            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.get("Location")).toBeNull();
        });

        test("against a greedy route at the root, it answers 404 with no Location, and the handler never runs", async () =>
        {
            const { httpKernel, calls } = kernelWithRoutes("greedy-root");
            const response = await httpKernel.handle(createRequestContext("//evil.example/a/b/"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.get("Location")).toBeNull();
            expect(calls.parameters).toEqual([]);
        });

        test("as a CORS preflight from an allowed origin, it is answered with no redirect", async () =>
        {
            const { httpKernel } = kernelWithRoutes("two-parameters", true);
            const response = await httpKernel.handle(createRequestContext("//evil.example/", {
                method: "OPTIONS",
                headers: {
                    Origin: "https://frontend.voltis.test",
                    "Access-Control-Request-Method": "GET",
                },
            }));

            expect(response.status).not.toBe(HttpStatus.PERMANENT_REDIRECT);
            expect(response.headers.get("Location")).toBeNull();
        });
    });

    describe("an empty segment inside a path", () =>
    {
        test("does not fill a parameter, so the handler never sees an empty id", async () =>
        {
            const { httpKernel, calls } = kernelWithRoutes("two-parameters");
            const response = await httpKernel.handle(createRequestContext("/users//edit"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(calls.parameters).toEqual([]);
        });
    });

    describe("the ordinary trailing-slash redirect", () =>
    {
        test("a static path with a trailing slash is redirected to the path without it", async () =>
        {
            const { httpKernel } = kernelWithRoutes("two-parameters");
            const response = await httpKernel.handle(createRequestContext("/about/"));

            expect(response.status).toBe(HttpStatus.PERMANENT_REDIRECT);
            expect(response.headers.get("Location")).toBe("/about");
        });

        test("a dynamic path with a trailing slash is redirected to the path without it, its query string kept", async () =>
        {
            const { httpKernel } = kernelWithRoutes("two-parameters");
            const response = await httpKernel.handle(createRequestContext("/voltis/framework/?tab=issues"));

            expect(response.status).toBe(HttpStatus.PERMANENT_REDIRECT);
            expect(response.headers.get("Location")).toBe("/voltis/framework?tab=issues");
        });

        test("its Location is built through SameOriginPath, as every other redirect the framework builds is", async () =>
        {
            const { httpKernel } = kernelWithRoutes("two-parameters");
            const coerce = spyOn(SameOriginPath, "coerce");

            try
            {
                await httpKernel.handle(createRequestContext("/about/"));

                expect(coerce).toHaveBeenCalledWith("/about");
            }
            finally
            {
                coerce.mockRestore();
            }
        });
    });
});
