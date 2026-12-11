import { describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import {
    appendTrail,
    createJsonRequestContext,
    createRequestContext,
    readTrail,
} from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class GlobalBeforeMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "global-before");
        return next();
    }
}

class FirstGlobalAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        appendTrail(context, "first-global-after");
        return response;
    }
}

class SecondGlobalAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        appendTrail(context, "second-global-after");
        return response;
    }
}

class ExcludedGlobalMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "excluded-global");
        return next();
    }
}

class BlockingGlobalMiddleware extends Middleware
{
    public handle(context: Context): HttpResponse
    {
        appendTrail(context, "blocked-global");
        return context.response.text("Blocked by global middleware.", HttpStatus.UNAUTHORIZED);
    }
}

class ThrowingRouteMiddleware extends Middleware
{
    public async handle(_context: Context, _next: MiddlewareNext): Promise<HttpResponse>
    {
        throw new Error("Route middleware exploded.");
    }
}

class LeakingGlobalNextMiddleware extends Middleware
{
    public static leakedNext: MiddlewareNext | null = null;

    public static reset(): void
    {
        this.leakedNext = null;
    }

    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        LeakingGlobalNextMiddleware.leakedNext = next;
        return next();
    }
}

class LeakingRouteNextMiddleware extends Middleware
{
    public static leakedNext: MiddlewareNext | null = null;

    public static reset(): void
    {
        this.leakedNext = null;
    }

    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        LeakingRouteNextMiddleware.leakedNext = next;
        return next();
    }
}

describe("HttpKernel middleware integration", () => {
    describe("handle", () => {
        test("runs global middleware around matched requests and preserves after registration order", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(GlobalBeforeMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(
                FirstGlobalAfterMiddleware,
                SecondGlobalAfterMiddleware
            );

            router.get("/dashboard", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/dashboard");
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(readTrail(context)).toEqual([
                "global-before",
                "handler",
                "first-global-after",
                "second-global-after",
            ]);
        });

        test("excludes matching global middleware for matched routes but still runs it for unmatched requests", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(ExcludedGlobalMiddleware);

            router.get("/public", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            }).withoutMiddleware(ExcludedGlobalMiddleware);
            router.compile(createTestServiceContainer());

            const matchedContext = createRequestContext("/public");
            const matchedResponse = await httpKernel.handle(matchedContext);

            expect(matchedResponse.status).toBe(HttpStatus.NO_CONTENT);
            expect(readTrail(matchedContext)).toEqual([
                "handler",
            ]);

            const unmatchedContext = createRequestContext("/missing");
            const unmatchedResponse = await httpKernel.handle(unmatchedContext);

            expect(unmatchedResponse.status).toBe(HttpStatus.NOT_FOUND);
            expect(readTrail(unmatchedContext)).toEqual([
                "excluded-global",
            ]);
        });

        test("runs the global middleware pipeline for not found, method not allowed, and redirect outcomes", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(GlobalBeforeMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(FirstGlobalAfterMiddleware);

            router.get("/articles", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            });
            router.get("/posts/:id", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const scenarios = [
                {
                    label: "not found",
                    context: createRequestContext("/missing"),
                    expectedStatus: HttpStatus.NOT_FOUND,
                },
                {
                    label: "method not allowed",
                    context: createRequestContext("/articles", {
                        method: "POST",
                    }),
                    expectedStatus: HttpStatus.METHOD_NOT_ALLOWED,
                },
                {
                    label: "redirect",
                    context: createRequestContext("/posts/123/"),
                    expectedStatus: HttpStatus.PERMANENT_REDIRECT,
                },
            ] as const;

            for (const scenario of scenarios)
            {
                const response = await httpKernel.handle(scenario.context);

                expect(response.status).toBe(scenario.expectedStatus);
                expect(readTrail(scenario.context)).toEqual([
                    "global-before",
                    "first-global-after",
                ]);
            }
        });

        test("short-circuits route execution when global middleware returns early", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(BlockingGlobalMiddleware);

            router.get("/private", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/private");
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
            expect(await response.text()).toBe("Blocked by global middleware.");
            expect(readTrail(context)).toEqual([
                "blocked-global",
            ]);
        });

        test("converts thrown middleware errors into a 500 response", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            const { transport: capturedTransport, restore: restoreLogger } = installCapturingLogger();

            router.get("/explode", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(ThrowingRouteMiddleware);
            router.compile(createTestServiceContainer());

            const context = createJsonRequestContext("/explode");

            try
            {
                const response = await httpKernel.handle(context);
                await log().flush();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                const errorBody = JSON.parse(await response.text());
                expect(errorBody.code).toBe("internal_server_error");
                expect(errorBody.message).toBe("500 Internal Server Error");
                expect(readTrail(context)).toEqual([]);

                const errorRecord = capturedTransport.records().find((record) =>
                    record.level === LogLevel.ERROR && record.channel === "HTTP"
                );
                expect(errorRecord).toBeDefined();
            }
            finally
            {
                restoreLogger();
            }
        });

        test("keeps route and global pipeline completion guards isolated per pipeline", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            LeakingGlobalNextMiddleware.reset();
            LeakingRouteNextMiddleware.reset();

            middlewareGlobalRegistry.registerBeforeMiddleware(LeakingGlobalNextMiddleware);

            router.get("/leak", (context) => {
                return context.response.empty();
            }).middleware(LeakingRouteNextMiddleware);
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/leak");
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(LeakingGlobalNextMiddleware.leakedNext).not.toBeNull();
            expect(LeakingRouteNextMiddleware.leakedNext).not.toBeNull();

            await expect(LeakingGlobalNextMiddleware.leakedNext!()).rejects.toThrow(
                "Middleware called next() after the pipeline has already completed."
            );
            await expect(LeakingRouteNextMiddleware.leakedNext!()).rejects.toThrow(
                "Middleware called next() after the pipeline has already completed."
            );
        });
    });

    describe("return-based middleware contract", () => {
        // The middleware contract has two idiomatic shapes:
        //   1. short-circuit — return an HttpResponse without calling next()
        //   2. pass-through or transform — call next() and return its result (optionally mutated)
        // Every code path must produce an HttpResponse; the runner rejects anything else
        // at runtime. These tests lock both shapes in.

        test("short-circuit: middleware that returns an HttpResponse without calling next() stops the pipeline", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            let handlerCalled = false;

            class ReturnShortCircuitMiddleware extends Middleware
            {
                public handle(context: Context): HttpResponse
                {
                    return context.response.text("short-circuit-by-return", HttpStatus.FORBIDDEN);
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(ReturnShortCircuitMiddleware);

            router.get("/protected", (context) => {
                handlerCalled = true;
                return context.response.text("should not reach handler");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/protected"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(await response.text()).toBe("short-circuit-by-return");
            expect(handlerCalled).toBe(false);
        });

        test("pass-through: middleware that returns `next()` directly is transparent to the response", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            let middlewareCallCount = 0;

            class PassThroughMiddleware extends Middleware
            {
                public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    middlewareCallCount += 1;
                    return next();
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(PassThroughMiddleware);

            router.get("/hello", (context) => {
                return context.response.text("hello-body", HttpStatus.OK);
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/hello"));

            expect(middlewareCallCount).toBe(1);
            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.text()).toBe("hello-body");
        });

        test("transform: middleware can capture next()'s response, mutate it, and return it", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            class ResponseDecoratorMiddleware extends Middleware
            {
                public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    const response = await next();
                    response.setHeader("X-Decorated-By", "ResponseDecoratorMiddleware");
                    return response;
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(ResponseDecoratorMiddleware);

            router.get("/decorated", (context) => {
                return context.response.text("decorated-body");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/decorated"));

            expect(await response.text()).toBe("decorated-body");
            expect(response.headers.get("X-Decorated-By")).toBe("ResponseDecoratorMiddleware");
        });
    });

    describe("onion chain end-to-end (return contract)", () => {
        // The onion chain is the central middleware invariant — each layer wraps the
        // next, before-code runs on the way in, after-code runs on the way out, and
        // returns propagate back up through every layer. These tests are the end-to-end
        // regression guard for that invariant under the return-based contract.

        test("three-layer onion: returns from the handler propagate back through every middleware in reverse order", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            class OuterMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(context, "outer-before");
                    const response = await next();
                    appendTrail(context, "outer-after");
                    response.setHeader("X-Trail-Outer", "seen");
                    return response;
                }
            }

            class MiddleMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(context, "middle-before");
                    const response = await next();
                    appendTrail(context, "middle-after");
                    response.setHeader("X-Trail-Middle", "seen");
                    return response;
                }
            }

            class InnerMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(context, "inner-before");
                    const response = await next();
                    appendTrail(context, "inner-after");
                    response.setHeader("X-Trail-Inner", "seen");
                    return response;
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(
                OuterMiddleware,
                MiddleMiddleware,
                InnerMiddleware
            );

            router.get("/onion", (context) => {
                appendTrail(context, "handler");
                return context.response.text("handler-body");
            });
            router.compile(createTestServiceContainer());

            const requestContext = createRequestContext("/onion");
            const response = await httpKernel.handle(requestContext);

            // Before-code runs outer → middle → inner → handler;
            // After-code runs inner → middle → outer on the unwind.
            expect(readTrail(requestContext)).toEqual([
                "outer-before",
                "middle-before",
                "inner-before",
                "handler",
                "inner-after",
                "middle-after",
                "outer-after",
            ]);

            // Every layer saw the handler's response and decorated it on the way back.
            expect(await response.text()).toBe("handler-body");
            expect(response.headers.get("X-Trail-Inner")).toBe("seen");
            expect(response.headers.get("X-Trail-Middle")).toBe("seen");
            expect(response.headers.get("X-Trail-Outer")).toBe("seen");
        });

        test("short-circuit in the middle of the onion: outer middleware still runs its after-code with the short-circuit response", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            let handlerCalled = false;

            class OuterMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(context, "outer-before");
                    const response = await next();
                    appendTrail(context, "outer-after");
                    response.setHeader("X-Outer-Ran-After", "yes");
                    return response;
                }
            }

            class ShortCircuitMiddleware extends Middleware
            {
                public handle(context: Context): HttpResponse
                {
                    appendTrail(context, "short-circuit");
                    return context.response.text("denied", HttpStatus.FORBIDDEN);
                }
            }

            class DeeperMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(context, "deeper-before");
                    const response = await next();
                    appendTrail(context, "deeper-after");
                    return response;
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(
                OuterMiddleware,
                ShortCircuitMiddleware,
                DeeperMiddleware
            );

            router.get("/gated", (context) => {
                handlerCalled = true;
                return context.response.text("unreachable");
            });
            router.compile(createTestServiceContainer());

            const requestContext = createRequestContext("/gated");
            const response = await httpKernel.handle(requestContext);

            // Deeper middleware and the handler never ran; outer-after did, because it
            // had already entered the onion before the short-circuit fired.
            expect(handlerCalled).toBe(false);
            expect(readTrail(requestContext)).toEqual([
                "outer-before",
                "short-circuit",
                "outer-after",
            ]);

            // The short-circuit response propagates back up and the outer layer still
            // decorates it — this is the key reason "return the response" matters for
            // cross-cutting concerns like CORS, tracing, response-time headers.
            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(await response.text()).toBe("denied");
            expect(response.headers.get("X-Outer-Ran-After")).toBe("yes");
        });

        test("onion with route-level middleware: global middleware wraps group and route middleware which wrap the handler", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            class GlobalMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(context, "global-before");
                    const response = await next();
                    appendTrail(context, "global-after");
                    return response;
                }
            }

            class RouteMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(context, "route-before");
                    const response = await next();
                    appendTrail(context, "route-after");
                    return response;
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(GlobalMiddleware);

            router.get("/nested", (context) => {
                appendTrail(context, "handler");
                return context.response.text("nested-body");
            }).middleware(RouteMiddleware);
            router.compile(createTestServiceContainer());

            const requestContext = createRequestContext("/nested");
            const response = await httpKernel.handle(requestContext);

            expect(readTrail(requestContext)).toEqual([
                "global-before",
                "route-before",
                "handler",
                "route-after",
                "global-after",
            ]);
            expect(await response.text()).toBe("nested-body");
        });

        test("middleware that returns a fresh HttpResponse instance (not context.response) throws — preventing silent loss of CORS/tracing headers", async () => {
            // Regression guard for the CORS/decorator footgun: before the contract was
            // tightened, a middleware that returned `return new HttpResponse()...` would
            // silently strip headers written to context.response by framework
            // decorators (e.g. CorsRequestProcessor's applySimpleResponseHeaders). The
            // runner must now reject fresh instances loudly.
            //
            // HttpKernel.handle catches thrown errors and converts them to a 500
            // response, so we verify the 500 surfaces AND that the framework logs
            // the diagnostic on the HTTP channel via the Logger.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            const { transport: capturedTransport, restore: restoreLogger } = installCapturingLogger();

            class FreshResponseMiddleware extends Middleware
            {
                public handle(): HttpResponse
                {
                    const fresh = new HttpResponse();
                    fresh.setHeader("X-From-Fresh-Instance", "yes");
                    return fresh.text("fresh-body", HttpStatus.ACCEPTED);
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(FreshResponseMiddleware);

            router.get("/fresh", (context) => {
                return context.response.text("should be reached but replaced by error");
            });
            router.compile(createTestServiceContainer());

            try
            {
                const response = await httpKernel.handle(createJsonRequestContext("/fresh"));
                await log().flush();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                const freshErrorBody = JSON.parse(await response.text());
                expect(freshErrorBody.code).toBe("internal_server_error");
                expect(freshErrorBody.message).toBe("500 Internal Server Error");

                const errorRecord = capturedTransport.records().find((record) =>
                    record.level === LogLevel.ERROR && record.channel === "HTTP"
                );
                expect(errorRecord).toBeDefined();
                expect(errorRecord?.message).toBe("Unhandled exception on GET /fresh");

                expect((errorRecord?.context.error as Error | undefined)?.message).toMatch(
                    /returned a different HttpResponse instance than `context\.response`/
                );
            }
            finally
            {
                restoreLogger();
            }
        });

        test("plain handler that forgets to return surfaces as a 500 at the HttpKernel boundary with the empty()-suggestion error logged", async () => {
            // End-to-end guard: a handler whose type is bypassed and returns undefined
            // must not silently ship mutations through the rest of the pipeline. The
            // invoker throws, HttpKernel catches, and the client sees a 500 with the
            // framework's diagnostic message logged so developers can spot the root
            // cause quickly.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            const { transport: capturedTransport, restore: restoreLogger } = installCapturingLogger();

            // Cast through `unknown` to bypass the RoutePlainHandler type-level
            // guarantee — this models a handler that escapes TypeScript via `any`,
            // a structurally-compatible third-party function, or similar.
            const forgotReturnHandler = ((context: Context): unknown => {
                context.response.text("mutations-never-land");
                return undefined;
            }) as unknown as (context: unknown) => HttpResponse;

            router.get("/forgot-return", forgotReturnHandler);
            router.compile(createTestServiceContainer());

            try
            {
                const response = await httpKernel.handle(createJsonRequestContext("/forgot-return"));
                await log().flush();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                const forgotReturnBody = JSON.parse(await response.text());
                expect(forgotReturnBody.code).toBe("internal_server_error");
                expect(forgotReturnBody.message).toBe("500 Internal Server Error");

                const errorRecord = capturedTransport.records().find((record) =>
                    record.level === LogLevel.ERROR && record.channel === "HTTP"
                );
                expect(errorRecord).toBeDefined();
                expect(errorRecord?.message).toBe("Unhandled exception on GET /forgot-return");

                expect((errorRecord?.context.error as Error | undefined)?.message).toMatch(
                    /did not return an HttpResponse.*context\.response\.empty\(\)/s
                );
            }
            finally
            {
                restoreLogger();
            }
        });

        test("handler returning context.response.empty() produces a 204 No Content through the full HttpKernel + middleware pipeline", async () => {
            // End-to-end validation of the idiomatic no-body shape. The response
            // goes through global middleware, Router dispatch, and HttpKernel
            // response finalisation — all layers must preserve the 204 status and
            // empty body.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            router.delete("/users/:id", (context) => {
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createRequestContext("/users/42", { method: "DELETE" })
            );

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(await response.text()).toBe("");
        });
    });
});
