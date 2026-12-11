import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { MiddlewareGroupRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { HttpGroup } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteParamValues } from "#voltis/modules/Http/Routing/Types/RoutePathParams";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The router on its own, through its public surface: compiling routes
 * and dispatching requests to them, the methods each registers, how
 * routes are counted, the guards on its lifecycle, and the list of
 * every route it serves with the middleware that runs for each, which
 * the server reads as it starts so the Session and Auth modules can
 * check how the routes use them.
 */

function createRequestContext(path: string, init: RequestInit = {}): Context
{
    return testContext(new Request(`https://voltis.test${path}`, init));
}

/** A global middleware that runs before every route's own. */
class RequestIdStamp extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

/** A global middleware registered to run after every route's own. */
class ResponseTimer extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

/** A middleware a group of routes declares. */
class LoadsVisitor extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

/** A middleware one route declares for itself. */
class ChecksToken extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

describe("Router routing integration", () => {
    describe("compile and dispatch", () => {
        test("matches each trailing optional parameter suffix in order", async () => {
            const router = new Router();
            const matchedParams: RouteParamValues[] = [];

            router.get("/users/:id?/:action?", (context) => {
                matchedParams.push(context.request.params);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const rootResult = await router.dispatch(createRequestContext("/users"));
            const singleSegmentResult = await router.dispatch(createRequestContext("/users/123"));
            const twoSegmentResult = await router.dispatch(createRequestContext("/users/123/edit"));

            expect(rootResult.status).toBe("matched");
            expect(singleSegmentResult.status).toBe("matched");
            expect(twoSegmentResult.status).toBe("matched");
            expect(matchedParams).toEqual([
                {},
                {
                    id: "123",
                },
                {
                    id: "123",
                    action: "edit",
                },
            ]);
        });

        test("matches regex fallback greedy tails when the path ends before the wildcard segment", async () => {
            const router = new Router();
            const matchedParams: RouteParamValues[] = [];

            router.get("/files/:kind([a-z]+)/**", (context) => {
                return context.response.empty();
            });

            router.get("/files/:kind(\\d+)/**", (context) => {
                matchedParams.push(context.request.params);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const endOfPathResult = await router.dispatch(createRequestContext("/files/123"));
            const nestedPathResult = await router.dispatch(createRequestContext("/files/123/archive/report.txt"));

            expect(endOfPathResult.status).toBe("matched");
            expect(nestedPathResult.status).toBe("matched");
            expect(matchedParams).toEqual([
                {
                    kind: "123",
                    greedyWildcard: "",
                },
                {
                    kind: "123",
                    greedyWildcard: "archive/report.txt",
                },
            ]);
        });

        test("uses the matched method's parameter names for shared regex fallback buckets", async () => {
            const router = new Router();
            const matchedParams: RouteParamValues[] = [];

            router.get("/assets/:kind([a-z]+)/:asset([a-z]+)", (context) => {
                return context.response.empty();
            });

            router.get("/assets/:kind(\\d+)/:fileId(\\d+)", (context) => {
                matchedParams.push(context.request.params);
                return context.response.empty();
            });

            router.post("/assets/:category(\\d+)/:uploadId(\\d+)", (context) => {
                matchedParams.push(context.request.params);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const getResult = await router.dispatch(createRequestContext("/assets/123/456"));
            const postResult = await router.dispatch(createRequestContext("/assets/123/456", {
                method: "POST",
            }));

            expect(getResult.status).toBe("matched");
            expect(postResult.status).toBe("matched");
            expect(matchedParams).toEqual([
                {
                    kind: "123",
                    fileId: "456",
                },
                {
                    category: "123",
                    uploadId: "456",
                },
            ]);
        });

        test("redirects trailing slashes to the canonical path while preserving the query string", async () => {
            const router = new Router();

            router.get("/posts/:id", (context) => {
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const redirectResult = await router.dispatch(createRequestContext("/posts/123/?draft=1"));

            expect(redirectResult).toEqual({
                status: "redirect",
                location: "/posts/123?draft=1",
                statusCode: HttpStatus.PERMANENT_REDIRECT,
            });
        });

        test("allows HEAD requests to reuse GET route definitions", async () => {
            const router = new Router();
            const handledRequestMethods: HttpMethod[] = [];

            router.get("/health", (context) => {
                handledRequestMethods.push(context.request.method);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const headContext = createRequestContext("/health", {
                method: "HEAD",
            });
            const headResult = await router.dispatch(headContext);

            expect(headResult.status).toBe("matched");
            expect(handledRequestMethods).toEqual([HttpMethod.HEAD]);
            expect(headContext.request.route).toEqual({
                method: HttpMethod.GET,
                path: "/health",
                params: {},
                name: null,
            });
        });

        test("returns a method-not-allowed result with the bucket allow header", async () => {
            const router = new Router();

            router.get("/health", (context) => {
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const postResult = await router.dispatch(createRequestContext("/health", {
                method: "POST",
            }));

            expect(postResult).toEqual({
                status: "method-not-allowed",
                allowHeader: "GET, HEAD",
            });
        });

        test("a HEAD request to a path with only a POST route is method-not-allowed, and the Allow header lists only POST — never GET or HEAD", async () => {
            // The HEAD→GET reuse only fires when a GET route exists at the path.
            // Here only POST is registered, so there is no GET for HEAD to borrow:
            // HEAD must fall through to method-not-allowed. The bucket Allow header
            // is built from the registered method mask alone, so it advertises
            // exactly "POST". A regression that advertised GET/HEAD here (e.g. by
            // unconditionally adding the HEAD mask, or treating any path as GET-able)
            // would lie to the client about what the resource accepts.
            const router = new Router();

            router.post("/widgets", (context) => {
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const headResult = await router.dispatch(createRequestContext("/widgets", {
                method: "HEAD",
            }));

            expect(headResult).toEqual({
                status: "method-not-allowed",
                allowHeader: "POST",
            });

            // Pin the absence explicitly so the intent survives any future change
            // to how the Allow header is composed.
            if (headResult.status !== "method-not-allowed")
            {
                throw new Error("Expected a method-not-allowed result — test is misconfigured.");
            }

            expect(headResult.allowHeader).not.toContain(HttpMethod.GET);
            expect(headResult.allowHeader).not.toContain(HttpMethod.HEAD);
        });

        test("reports method-not-allowed for OPTIONS when no OPTIONS handler is registered — the 204 courtesy is kernel policy, not router policy", async () => {
            // The router reports routing facts; the HttpKernel decides that a
            // bare OPTIONS request deserves a 204 + Allow instead of a 405.
            // Pinning the raw dispatch result here stops a refactor from
            // moving that policy into the router, where it would also leak
            // into the CORS preflight resolver that shares route resolution.
            const router = new Router();

            router.get("/health", (context) => {
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const optionsResult = await router.dispatch(createRequestContext("/health", {
                method: "OPTIONS",
            }));

            expect(optionsResult).toEqual({
                status: "method-not-allowed",
                allowHeader: "GET, HEAD",
            });
        });

        test("dispatches nested grouped routes with merged prefixes", async () => {
            const router = new Router();
            const matchedParams: RouteParamValues[] = [];

            router.group("/api", (apiRoutes) => {
                apiRoutes.group("/v1", (versionedRoutes) => {
                    versionedRoutes.get("/users/:id", (context) => {
                        matchedParams.push(context.request.params);
                        return context.response.empty();
                    });
                });
            });

            router.compile(createTestServiceContainer());

            const routeResult = await router.dispatch(createRequestContext("/api/v1/users/42"));

            expect(routeResult.status).toBe("matched");
            expect(matchedParams).toEqual([
                {
                    id: "42",
                },
            ]);
        });
    });

    describe("HTTP method registration", () => {
        test("registers and dispatches a directly registered HEAD route", async () => {
            const router = new Router();
            const handledMethods: HttpMethod[] = [];

            router.head("/ping", (context) => {
                handledMethods.push(context.request.method);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const result = await router.dispatch(createRequestContext("/ping", {
                method: "HEAD",
            }));

            expect(result.status).toBe("matched");
            expect(handledMethods).toEqual([HttpMethod.HEAD]);
        });

        test("registers and dispatches a PUT route", async () => {
            const router = new Router();
            const handledMethods: HttpMethod[] = [];

            router.put("/users/:id", (context) => {
                handledMethods.push(context.request.method);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const result = await router.dispatch(createRequestContext("/users/42", {
                method: "PUT",
            }));

            expect(result.status).toBe("matched");
            expect(handledMethods).toEqual([HttpMethod.PUT]);
        });

        test("registers and dispatches a PATCH route", async () => {
            const router = new Router();
            const handledMethods: HttpMethod[] = [];

            router.patch("/users/:id", (context) => {
                handledMethods.push(context.request.method);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const result = await router.dispatch(createRequestContext("/users/42", {
                method: "PATCH",
            }));

            expect(result.status).toBe("matched");
            expect(handledMethods).toEqual([HttpMethod.PATCH]);
        });

        test("registers and dispatches a DELETE route", async () => {
            const router = new Router();
            const handledMethods: HttpMethod[] = [];

            router.delete("/users/:id", (context) => {
                handledMethods.push(context.request.method);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const result = await router.dispatch(createRequestContext("/users/42", {
                method: "DELETE",
            }));

            expect(result.status).toBe("matched");
            expect(handledMethods).toEqual([HttpMethod.DELETE]);
        });

        test("registers and dispatches an OPTIONS route", async () => {
            const router = new Router();
            const handledMethods: HttpMethod[] = [];

            router.options("/users", (context) => {
                handledMethods.push(context.request.method);
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const result = await router.dispatch(createRequestContext("/users", {
                method: "OPTIONS",
            }));

            expect(result.status).toBe("matched");
            expect(handledMethods).toEqual([HttpMethod.OPTIONS]);
        });
    });

    describe("route counting", () => {
        test("returns the number of registered route definitions before compilation", () => {
            const router = new Router();

            router.get("/users", (context) => context.response.empty());
            router.post("/users", (context) => context.response.empty());
            router.get("/posts", (context) => context.response.empty());

            expect(router.count()).toBe(3);
        });

        test("returns the compiled route count after compilation, which includes optional parameter expansions", () => {
            const router = new Router();

            // /users/:id? expands to two compiled routes: /users and /users/:id
            router.get("/users/:id?", (context) => context.response.empty());
            router.post("/users", (context) => context.response.empty());

            router.compile(createTestServiceContainer());

            expect(router.count()).toBe(3);
        });
    });

    describe("served routes: every route the server will answer, with the middleware that runs for it", () => {
        /** The global middleware an app's kernel registers: one before every route, one after. */
        function globalMiddleware(): MiddlewareGlobalRegistry
        {
            return new MiddlewareGlobalRegistry().registerBeforeMiddleware(RequestIdStamp).registerAfterMiddleware(ResponseTimer);
        }

        /** The web group as the app declares it, which a route names by its key. */
        function webGroup(): MiddlewareGroupRegistry
        {
            const groupRegistry = new MiddlewareGroupRegistry();

            groupRegistry.register(HttpGroup.Web, [LoadsVisitor], "the app's HTTP kernel");

            return groupRegistry;
        }

        test("lists each route's method, its path and every middleware that runs for it: the global ones and its own built stack, a group's expanded", () => {
            const router = new Router();

            router.group({ middleware: [HttpGroup.Web] }, (group) => {
                group.post("/profile", (context) => context.response.empty()).middleware(ChecksToken);
            });
            router.get("/health", (context) => context.response.empty());

            router.compile(createTestServiceContainer(), webGroup());

            expect(router.servedRoutes(globalMiddleware())).toEqual([
                { method: HttpMethod.POST, path: "/profile", middleware: [RequestIdStamp, ResponseTimer, LoadsVisitor, ChecksToken] },
                { method: HttpMethod.GET, path: "/health", middleware: [RequestIdStamp, ResponseTimer] },
            ]);
        });

        test("leaves out what a route removed with withoutMiddleware(), whether a global middleware or one its group declares", () => {
            const router = new Router();

            router.group({ middleware: [HttpGroup.Web] }, (group) => {
                group.post("/webhook", (context) => context.response.empty()).withoutMiddleware(LoadsVisitor, RequestIdStamp);
            });

            router.compile(createTestServiceContainer(), webGroup());

            expect(router.servedRoutes(globalMiddleware())).toEqual([
                { method: HttpMethod.POST, path: "/webhook", middleware: [ResponseTimer] },
            ]);
        });

        test("includes the fallback route, under a label in place of a path, with the middleware of the group it was registered in", () => {
            const router = new Router();

            router.group({ middleware: [HttpGroup.Web] }, (group) => {
                group.fallback((context) => context.response.empty());
            });

            router.compile(createTestServiceContainer(), webGroup());

            expect(router.servedRoutes(new MiddlewareGlobalRegistry())).toEqual([
                { method: HttpMethod.GET, path: "(fallback)", middleware: [LoadsVisitor] },
            ]);
        });

        test("an instance of a middleware class is identified by its class, and a plain object registered as middleware by the object itself", () => {
            const router = new Router();
            const plainObjectMiddleware = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            };

            router.post("/action", (context) => context.response.empty()).middleware(new ChecksToken(), plainObjectMiddleware);

            router.compile(createTestServiceContainer());

            const servedMiddleware = router.servedRoutes(new MiddlewareGlobalRegistry())[0]?.middleware ?? [];

            expect(servedMiddleware).toHaveLength(2);
            expect(servedMiddleware[0]).toBe(ChecksToken);
            expect(servedMiddleware[1]).toBe(plainObjectMiddleware);
        });

        test("reads the same list the kernel reads for a request that matched the route", () => {
            const router = new Router();

            router.group({ middleware: [HttpGroup.Web] }, (group) => {
                group.post("/profile", (context) => context.response.empty()).middleware(ChecksToken);
            });

            router.compile(createTestServiceContainer(), webGroup());

            const middlewareGlobalRegistry = globalMiddleware();
            const context = createRequestContext("/profile", { method: "POST" });
            const resolved = router.resolve(context);

            if (resolved.status !== "matched")
            {
                throw new Error(`expected POST /profile to match, but it was '${resolved.status}'`);
            }

            expect(router.middlewareThatRunsFor(resolved.handle.definition, middlewareGlobalRegistry))
                .toEqual(router.servedRoutes(middlewareGlobalRegistry)[0]?.middleware ?? []);
        });

        test("refuses to list the routes before the router has been compiled, which is what builds each route's stack", () => {
            const router = new Router();

            router.post("/profile", (context) => context.response.empty());

            expect(() => router.servedRoutes(new MiddlewareGlobalRegistry())).toThrow("Cannot list the served routes before the router has been compiled.");
        });
    });

    describe("router guards", () => {
        test("rejects dispatch attempts before the router has been compiled", async () => {
            const router = new Router();

            router.get("/users", (context) => {
                return context.response.empty();
            });

            await expect(router.dispatch(createRequestContext("/users"))).rejects.toThrow(
                "Cannot dispatch requests before the router has been compiled."
            );
        });

        test("prevents registering new routes after compilation", () => {
            const router = new Router();

            router.get("/users", (context) => {
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            expect(() => {
                router.get("/posts", (context) => {
                    return context.response.empty();
                });
            }).toThrow("Cannot register routes after the router has been compiled.");
        });

        test("rejects grouped domain routes until domain routing is implemented", () => {
            const router = new Router();

            router.group({
                prefix: "/admin",
                domain: "admin.voltis.test",
            }, (adminRoutes) => {
                adminRoutes.get("/users", (context) => {
                    return context.response.empty();
                });
            });

            expect(() => {
                router.compile(createTestServiceContainer());
            }).toThrow("Domain and subdomain routing are planned but not yet implemented for /admin/users.");
        });

        test("the default route-handler invoker rejects controller action references because it cannot dispatch them", async () => {
            const router = new Router();
            const fakeControllerActionReference = {
                [Symbol.for("voltis.controller-action-reference")]: true as const,
                controllerClass: class extends Object {} as unknown as new () => unknown,
                methodName: "index",
            };

            router.get("/admin", fakeControllerActionReference as unknown as Parameters<typeof router.get>[1]);
            router.compile(createTestServiceContainer());

            await expect(router.dispatch(createRequestContext("/admin"))).rejects.toThrow(
                "Router.dispatch() cannot dispatch a controller action reference without an explicit RouteHandlerInvoker."
            );
        });
    });

    describe("executeMatchedRoute default invoker", () => {
        // Regression guard for API symmetry between `dispatch` and `executeMatchedRoute`.
        // Both are public methods that end up invoking a handler via a RouteHandlerInvoker;
        // both now default to the plain-handler invoker when one is not supplied so test
        // authors and advanced callers aren't forced to pass the framework's internal
        // invoker just to execute a plain-function handler.
        test("executeMatchedRoute runs the handler using the plain-handler default when no invoker is supplied", async () => {
            const router = new Router();
            let handlerInvocations = 0;

            router.get("/health", (context) => {
                handlerInvocations += 1;
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            const context = createRequestContext("/health");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            await router.executeMatchedRoute(context, resolveResult.handle);

            expect(handlerInvocations).toBe(1);
        });

        test("executeMatchedRoute with the default invoker rejects controller action references with the same error dispatch() does", async () => {
            const router = new Router();
            const fakeControllerActionReference = {
                [Symbol.for("voltis.controller-action-reference")]: true as const,
                controllerClass: class extends Object {} as unknown as new () => unknown,
                methodName: "show",
            };

            router.get(
                "/admin",
                fakeControllerActionReference as unknown as Parameters<typeof router.get>[1]
            );
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/admin");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            await expect(router.executeMatchedRoute(context, resolveResult.handle)).rejects.toThrow(
                "Router.dispatch() cannot dispatch a controller action reference without an explicit RouteHandlerInvoker."
            );
        });
    });

    describe("plain handler return contract (strict context.response)", () => {
        // Every handler must return context.response. Void returns, fresh HttpResponse
        // returns, and other return shapes all throw at runtime. For no-body responses,
        // `return context.response.empty()` (204 by default) is the idiom.
        test("handler that returns context.response has its return used to finalise the response", async () => {
            const router = new Router();

            router.get("/explicit", (context) => {
                return context.response.text("explicit-return");
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/explicit");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            const response = await router.executeMatchedRoute(context, resolveResult.handle);

            expect(response).toBe(context.response);
            expect(await response.toBunResponse().text()).toBe("explicit-return");
        });

        test("handler that returns context.response.empty() produces a 204 No Content response", async () => {
            // Idiomatic shape for handlers with no response body (DELETE routes,
            // fire-and-forget triggers, webhook acknowledgements).
            const router = new Router();

            router.get("/empty", (context) => {
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/empty");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            const response = await router.executeMatchedRoute(context, resolveResult.handle);

            expect(response).toBe(context.response);
            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(await response.toBunResponse().text()).toBe("");
        });

        test("handler that returns context.response.noContent() is equivalent to empty() and produces 204", async () => {
            const router = new Router();

            router.get("/no-content", (context) => {
                return context.response.noContent();
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/no-content");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            const response = await router.executeMatchedRoute(context, resolveResult.handle);

            expect(response).toBe(context.response);
            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(await response.toBunResponse().text()).toBe("");
        });

        test("handler that forgets to return throws a clear runtime error suggesting empty()", async () => {
            // Regression guard: under earlier drafts the invoker silently fell back to
            // context.response when a handler forgot to return, which hid the bug. The
            // strict contract now fails loudly with guidance toward `empty()`/`noContent()`.
            const router = new Router();

            // Cast through `unknown` to bypass the RoutePlainHandler compile-time
            // check — this models a handler that escapes typing (e.g. via `any`).
            const forgotReturnHandler = ((context: Context): unknown => {
                context.response.text("mutations-never-land");
                return undefined;
            }) as unknown as (context: unknown) => HttpResponse;

            router.get("/forgot-return", forgotReturnHandler);
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/forgot-return");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            await expect(router.executeMatchedRoute(context, resolveResult.handle))
                .rejects.toThrow(/did not return an HttpResponse.*context\.response\.empty\(\)/s);
        });

        test("handler that returns a fresh HttpResponse instance throws a clear runtime error", async () => {
            // Regression guard for the CORS footgun: a fresh HttpResponse return
            // silently strips headers written to context.response by framework
            // middleware (e.g. CorsRequestProcessor's Access-Control-Allow-Origin).
            const router = new Router();

            router.get("/fresh", () => {
                return new HttpResponse().text("should-throw", HttpStatus.ACCEPTED);
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/fresh");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            await expect(router.executeMatchedRoute(context, resolveResult.handle))
                .rejects.toThrow(/returned a different HttpResponse instance than `context\.response`/);
        });

        test("handler that bypasses the type system and returns a non-HttpResponse value throws a clear runtime error", async () => {
            const router = new Router();

            const misbehavingHandler = ((): unknown => {
                return { not: "a response" };
            }) as unknown as (context: unknown) => HttpResponse;

            router.get("/misbehaving", misbehavingHandler);
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/misbehaving");
            const resolveResult = router.resolve(context);

            if (resolveResult.status !== "matched")
            {
                throw new Error("Fixture route did not match — test is misconfigured.");
            }

            await expect(router.executeMatchedRoute(context, resolveResult.handle))
                .rejects.toThrow(/Route handler must return `context\.response`/);
        });
    });
});
