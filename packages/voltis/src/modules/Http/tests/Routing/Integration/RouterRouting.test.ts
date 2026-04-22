import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";

function createRequestContext(path: string, init: RequestInit = {}): Context
{
    return Context.create(new Request(`https://voltis.test${path}`, init));
}

describe("Router routing integration", () => {
    describe("compile and dispatch", () => {
        test("matches each trailing optional parameter suffix in order", async () => {
            const router = new Router();
            const matchedParams: RouteParamValues[] = [];

            router.get("/users/:id?/:action?", (context) => {
                matchedParams.push(context.request.params);
            });

            router.compile();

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

            router.get("/files/:kind([a-z]+)/**", () => {
                return undefined;
            });

            router.get("/files/:kind(\\d+)/**", (context) => {
                matchedParams.push(context.request.params);
            });

            router.compile();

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

            router.get("/assets/:kind([a-z]+)/:asset([a-z]+)", () => {
                return undefined;
            });

            router.get("/assets/:kind(\\d+)/:fileId(\\d+)", (context) => {
                matchedParams.push(context.request.params);
            });

            router.post("/assets/:category(\\d+)/:uploadId(\\d+)", (context) => {
                matchedParams.push(context.request.params);
            });

            router.compile();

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

            router.get("/posts/:id", () => {
                return undefined;
            });

            router.compile();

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
            });

            router.compile();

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
            });
        });

        test("returns a method-not-allowed result with the bucket allow header", async () => {
            const router = new Router();

            router.get("/health", () => {
                return undefined;
            });

            router.compile();

            const postResult = await router.dispatch(createRequestContext("/health", {
                method: "POST",
            }));

            expect(postResult).toEqual({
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
                    });
                });
            });

            router.compile();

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
            });

            router.compile();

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
            });

            router.compile();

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
            });

            router.compile();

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
            });

            router.compile();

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
            });

            router.compile();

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

            router.get("/users", () => undefined);
            router.post("/users", () => undefined);
            router.get("/posts", () => undefined);

            expect(router.count()).toBe(3);
        });

        test("returns the compiled route count after compilation, which includes optional parameter expansions", () => {
            const router = new Router();

            // /users/:id? expands to two compiled routes: /users and /users/:id
            router.get("/users/:id?", () => undefined);
            router.post("/users", () => undefined);

            router.compile();

            expect(router.count()).toBe(3);
        });
    });

    describe("router guards", () => {
        test("rejects dispatch attempts before the router has been compiled", async () => {
            const router = new Router();

            router.get("/users", () => {
                return undefined;
            });

            await expect(router.dispatch(createRequestContext("/users"))).rejects.toThrow(
                "Cannot dispatch requests before the router has been compiled."
            );
        });

        test("prevents registering new routes after compilation", () => {
            const router = new Router();

            router.get("/users", () => {
                return undefined;
            });

            router.compile();

            expect(() => {
                router.get("/posts", () => {
                    return undefined;
                });
            }).toThrow("Cannot register routes after the router has been compiled.");
        });

        test("rejects grouped domain routes until domain routing is implemented", () => {
            const router = new Router();

            router.group({
                prefix: "/admin",
                domain: "admin.voltis.test",
            }, (adminRoutes) => {
                adminRoutes.get("/users", () => {
                    return undefined;
                });
            });

            expect(() => {
                router.compile();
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
            router.compile();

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

            router.get("/health", () => {
                handlerInvocations += 1;
            });

            router.compile();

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
            router.compile();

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
});
