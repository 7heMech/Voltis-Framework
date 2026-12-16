import { describe, expect, test } from "bun:test";

import { Controller } from "#voltis/modules/Http/Controllers/Controller";
import { bindController } from "#voltis/modules/Http/Controllers/ControllerBinder";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { FallbackRouteScope } from "#voltis/modules/Http/Routing/Enums/FallbackRouteScope";
import { DuplicateFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/DuplicateFallbackRouteError";
import { ScopedFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/ScopedFallbackRouteError";
import type { RouteGroupRegistrar } from "#voltis/modules/Http/Routing/RouteGroupRegistrar";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteContext, RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * An application has one fallback route, which answers a `GET` or a
 * `HEAD` that asks for an HTML page when no route matched its path. It
 * never answers anything else, never hides a `405`, leaves the request
 * with no matched route, and is kept apart from the routes: no path, no
 * name, no URL, and no count of its own.
 */

const PAGE_ACCEPT = "text/html,application/xhtml+xml";

class PageControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.text("show");
    }
}

const PageController = bindController(PageControllerDefinition);

function fallbackHandler(context: RouteContext<Record<string, never>>): HttpResponse
{
    return context.response.text("the shell");
}

function routerWithFallback(): Router
{
    const router = new Router();

    router.get("/posts/:id", (context) => context.response.text("post"));
    router.post("/contact", (context) => context.response.text("sent"));
    router.fallback(fallbackHandler);

    return router.compile(createTestServiceContainer());
}

function contextFor(method: string, path: string, accept: string | null): Context
{
    const headers: Record<string, string> = accept === null ? {} : { Accept: accept };

    return testContext(new Request(`http://app.test${path}`, { method: method, headers: headers }));
}

describe("the fallback route", () =>
{
    describe("what it answers", () =>
    {
        test.each([
            ["a GET for an HTML page", "GET", PAGE_ACCEPT],
            ["a HEAD for an HTML page", "HEAD", PAGE_ACCEPT],
        ])("answers %s at a path no route matched, with no route state on the request", (_label, method, accept) =>
        {
            const context = contextFor(method, "/about/team", accept);
            const result = routerWithFallback().resolve(context);

            expect(result.status).toBe("matched");

            if (result.status !== "matched")
            {
                throw new Error("The fallback was expected to answer.");
            }

            expect(result.handle.isFallback).toBe(true);
            expect(result.handle.handler).toBe(fallbackHandler as RouteHandler);
            expect(context.request.route).toBeNull();
            expect(context.request.params).toEqual({});
        });

        test.each([
            ["a POST for an HTML page", "POST", PAGE_ACCEPT],
            ["a GET that accepts anything", "GET", "*/*"],
            ["a GET with no Accept header", "GET", null],
            ["a GET for an image", "GET", "image/avif,image/webp,*/*;q=0.8"],
            ["a GET for JSON", "GET", "application/json"],
        ])("does not answer %s", (_label, method, accept) =>
        {
            expect(routerWithFallback().resolve(contextFor(method, "/about/team", accept)).status).toBe("not-found");
        });

        test("never hides the 405 of a path with routes for other methods", () =>
        {
            expect(routerWithFallback().resolve(contextFor("GET", "/contact", PAGE_ACCEPT)).status).toBe("method-not-allowed");
        });

        test("leaves a matched route as it is", () =>
        {
            const result = routerWithFallback().resolve(contextFor("GET", "/posts/7", PAGE_ACCEPT));

            expect(result.status).toBe("matched");
            expect(result.status === "matched" ? result.handle.isFallback : null).toBe(false);
        });

        test("does nothing for an application that registered none", () =>
        {
            const router = new Router();

            router.get("/home", (context) => context.response.text("home"));

            expect(router.compile(createTestServiceContainer()).resolve(contextFor("GET", "/missing", PAGE_ACCEPT)).status).toBe("not-found");
        });
    });

    describe("kept apart from the routes", () =>
    {
        test("is not counted, named, indexed by controller action, or read for a body limit", () =>
        {
            const router = new Router();

            router.get("/home", (context) => context.response.text("home")).name("home");
            router.fallback(PageController.show);
            router.compile(createTestServiceContainer());

            expect(router.count()).toBe(1);
            expect(router.namedRouteRegistry().has("home")).toBe(true);
            expect(router.namedRouteRegistry().has("(fallback)")).toBe(false);
            expect(() => router.controllerActionRouteIndex().requireByAction(PageControllerDefinition, "show")).toThrow();
            expect(router.maxConfiguredRouteBodySize()).toBeNull();
        });
    });

    describe("its registration", () =>
    {
        test("a second one is refused, from the router and from a group", () =>
        {
            const fromRouter = new Router();
            const fromGroup = new Router();

            fromRouter.fallback(fallbackHandler);
            fromGroup.fallback(fallbackHandler);

            const routerRefusal = FailureCapture.thrown(() => fromRouter.fallback(fallbackHandler), DuplicateFallbackRouteError);
            const groupRefusal = FailureCapture.thrown(
                () => fromGroup.group({ middleware: [] }, (group) => group.fallback(fallbackHandler)),
                DuplicateFallbackRouteError
            );

            for (const refusal of [routerRefusal, groupRefusal])
            {
                expect(refusal.code).toBe("http-duplicate-fallback-route");
                expect(refusal.name).toBe("DuplicateFallbackRouteError");
                expect(refusal.message).toBe(
                    "A fallback route is already registered. An application has one fallback, which answers every page "
                    + "request no route matched: keep one router.fallback() or group.fallback() call and remove the other."
                );
            }

            expect(DuplicateFallbackRouteError.displayName).toBe("DuplicateFallbackRouteError");
        });

        test.each([
            ["a prefix", FallbackRouteScope.PREFIX, "/admin", (router: Router) => router.group({ prefix: "/admin" }, (group) => group.fallback(fallbackHandler))],
            ["a nested group under a prefix", FallbackRouteScope.PREFIX, "/admin", (router: Router) => router.group({ prefix: "/admin" }, (group) => group.group({ middleware: [] }, (inner) => inner.fallback(fallbackHandler)))],
            ["a domain", FallbackRouteScope.DOMAIN, "app.example.test", (router: Router) => router.group({ domain: "app.example.test" }, (group) => group.fallback(fallbackHandler))],
            ["a subdomain", FallbackRouteScope.SUBDOMAIN, "{tenant}", (router: Router) => router.group({ subdomain: "{tenant}" }, (group) => group.fallback(fallbackHandler))],
        ])("is refused in a group with %s, naming the scope and its value", (_label, scope, scopeValue, register) =>
        {
            const refusal = FailureCapture.thrown(() => register(new Router()), ScopedFallbackRouteError);

            expect(refusal.code).toBe("http-scoped-fallback-route");
            expect(refusal.name).toBe("ScopedFallbackRouteError");
            expect(refusal.scope).toBe(scope);
            expect(refusal.scopeValue).toBe(scopeValue);
            expect(refusal.message).toStartWith(`A fallback route cannot be registered in a group with a ${scope} ("${scopeValue}").`);
            expect(ScopedFallbackRouteError.displayName).toBe("ScopedFallbackRouteError");
        });

        test("an undefined handler is refused at registration, as a route's is", () =>
        {
            expect(() => new Router().fallback(undefined as unknown as RouteHandler<Record<string, never>>))
                .toThrow("Route handler for GET (fallback) is undefined.");
        });

        test("a registration after compile() is refused, as a route's is", () =>
        {
            const router = new Router();

            router.compile(createTestServiceContainer());

            expect(() => router.fallback(fallbackHandler)).toThrow("Cannot modify routes after the router has been compiled.");
        });

        test("a registration after compile() through a group kept from before it is refused too, and leaves no fallback", () =>
        {
            const router = new Router();
            let keptGroup: RouteGroupRegistrar | null = null;

            router.group({ middleware: [] }, (group) =>
            {
                keptGroup = group;
            });
            router.compile(createTestServiceContainer());

            expect(() => keptGroup?.fallback(fallbackHandler)).toThrow("Cannot modify routes after the router has been compiled.");
            expect(router.resolve(contextFor("GET", "/about/team", PAGE_ACCEPT)).status).toBe("not-found");
        });

        test("a middleware key no one registered, set by its group, fails the compile", () =>
        {
            const router = new Router();

            // @ts-expect-error -- the types refuse a key no one registered; the compile refuses it for an app past them.
            router.group({ middleware: ["no-such-middleware"] }, (group) => group.fallback(fallbackHandler));

            expect(() => router.compile(createTestServiceContainer())).toThrow("no-such-middleware");
        });
    });
});
