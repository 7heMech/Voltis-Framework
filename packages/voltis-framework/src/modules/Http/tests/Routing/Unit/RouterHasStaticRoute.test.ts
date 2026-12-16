import { describe, expect, test } from "bun:test";

import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * `hasStaticRoute()` is what the server asks as it starts, to name the
 * GET routes a public file of the same path keeps requests from. Only a
 * route with no parameters in its path counts: `/:slug` matches every
 * file's path by design, and is not a mistake to report.
 */
function compiledRouter(): Router
{
    const router = new Router();

    router.get("/robots.txt", (context) => context.response.text("robots"));
    router.post("/feed.xml", (context) => context.response.text("feed"));
    router.get("/posts/:slug", (context) => context.response.text("post"));
    router.get("/docs/", (context) => context.response.text("docs"));

    return router.compile(createTestServiceContainer());
}

describe("Router.hasStaticRoute()", () =>
{
    test.each([
        ["a static GET route at the path", HttpMethod.GET, "/robots.txt", true],
        ["a static route for another method only", HttpMethod.GET, "/feed.xml", false],
        ["that other method itself", HttpMethod.POST, "/feed.xml", true],
        ["a path only a route with a parameter matches", HttpMethod.GET, "/posts/hello", false],
        ["a path no route has", HttpMethod.GET, "/missing.txt", false],
        ["a static route written with a trailing slash, asked without one", HttpMethod.GET, "/docs", true],
    ] as const)("is %s: %s %s -> %s", (_label, method, path, expected) =>
    {
        expect(compiledRouter().hasStaticRoute(method, path)).toBe(expected);
    });
});
