import { describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "#voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import { MiddlewareResolver } from "#voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "#voltis/modules/Http/Middleware/MiddlewareRunner";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    appendTrail,
    createRequestContext,
    readTrail,
} from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import type { MiddlewareReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class TrackingMiddlewareResolver extends MiddlewareResolver
{
    public resolveCallCount: number = 0;

    public override async resolve(middlewareReference: MiddlewareReference): Promise<MiddlewareContract>
    {
        this.resolveCallCount++;
        return super.resolve(middlewareReference);
    }
}

describe("MiddlewareRunner", () => {
    describe("run", () => {
        test("short-circuits directly to the destination when the stack is empty", async () => {
            const middlewareResolver = new TrackingMiddlewareResolver(createTestServiceContainer());
            const middlewareRunner = new MiddlewareRunner(middlewareResolver);
            const context = createRequestContext("/");
            let destinationCallCount = 0;

            await middlewareRunner.run(context, [], async () => {
                destinationCallCount++;
                return context.response.empty();
            });

            expect(destinationCallCount).toBe(1);
            expect(middlewareResolver.resolveCallCount).toBe(0);
        });

        test("executes middleware in onion order around the destination", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(createTestServiceContainer()));
            const context = createRequestContext("/");

            const firstMiddleware = {
                handle: async function(middlewareContext: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(middlewareContext, "first-before");
                    const response = await next();
                    appendTrail(middlewareContext, "first-after");
                    return response;
                },
            } satisfies MiddlewareContract;

            const secondMiddleware = {
                handle: async function(middlewareContext: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(middlewareContext, "second-before");
                    const response = await next();
                    appendTrail(middlewareContext, "second-after");
                    return response;
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [firstMiddleware, secondMiddleware], async () => {
                appendTrail(context, "destination");
                return context.response.empty();
            });

            expect(readTrail(context)).toEqual([
                "first-before",
                "second-before",
                "destination",
                "second-after",
                "first-after",
            ]);
        });

        test("supports middleware that chains off the next() promise without async/await", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(createTestServiceContainer()));
            const context = createRequestContext("/");

            const middleware = {
                handle: function(middlewareContext: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    appendTrail(middlewareContext, "before");

                    return next().then((response) => {
                        appendTrail(middlewareContext, "after");
                        return response;
                    });
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [middleware], async () => {
                appendTrail(context, "destination");
                return context.response.empty();
            });

            expect(readTrail(context)).toEqual([
                "before",
                "destination",
                "after",
            ]);
        });

        test("allows middleware to short-circuit by returning an HttpResponse without calling next()", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(createTestServiceContainer()));
            const context = createRequestContext("/");
            let destinationCalled = false;

            const blockingMiddleware = {
                handle: function(middlewareContext: Context): HttpResponse
                {
                    appendTrail(middlewareContext, "blocked");
                    return middlewareContext.response.empty();
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [blockingMiddleware], async () => {
                destinationCalled = true;
                return context.response.empty();
            });

            expect(destinationCalled).toBe(false);
            expect(readTrail(context)).toEqual(["blocked"]);
        });

        test("throws at runtime when a middleware bypasses the type system and returns something other than an HttpResponse", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(createTestServiceContainer()));
            const context = createRequestContext("/");

            // Force the compiler to accept the invalid return shape by casting through unknown.
            // This models what happens when a userland middleware class uses `any` types or
            // structurally-compatible third-party types that drop the return guarantee.
            const misbehavingMiddleware = {
                handle: function(): unknown
                {
                    return { not: "a response" };
                },
            } as unknown as MiddlewareContract;

            await expect(middlewareRunner.run(context, [misbehavingMiddleware], async () => {
                return context.response.empty();
            })).rejects.toThrow(/Middleware must return an HttpResponse/);
        });

        test("throws when middleware calls next() multiple times", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(createTestServiceContainer()));
            const context = createRequestContext("/");

            const invalidMiddleware = {
                handle: async function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    await next();
                    return next();
                },
            } satisfies MiddlewareContract;

            await expect(middlewareRunner.run(context, [invalidMiddleware], async () => {
                return context.response.empty();
            })).rejects.toThrow("Middleware cannot call next() multiple times within the same pipeline.");
        });

        test("throws when a leaked next() callback is called after the pipeline completes", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(createTestServiceContainer()));
            const context = createRequestContext("/");
            let leakedNext: MiddlewareNext | null = null;

            const leakingMiddleware = {
                handle: async function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    leakedNext = next;
                    return next();
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [leakingMiddleware], async () => {
                appendTrail(context, "destination");
                return context.response.empty();
            });

            expect(leakedNext).not.toBeNull();

            await expect(leakedNext!()).rejects.toThrow(
                "Middleware called next() after the pipeline has already completed."
            );
        });

        test("throws when a middleware returns a fresh HttpResponse instance instead of context.response", async () => {
            // Unit-level regression guard for the CORS/decorator footgun. A middleware
            // constructing a fresh HttpResponse and returning it would otherwise silently
            // bypass any framework decorator that writes to context.response (CORS
            // headers, response timing, tracing). The runner rejects this loudly.
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(createTestServiceContainer()));
            const context = createRequestContext("/");

            const freshInstanceMiddleware = {
                handle: function(): HttpResponse
                {
                    return new HttpResponse().text("fresh-instance");
                },
            } satisfies MiddlewareContract;

            await expect(middlewareRunner.run(context, [freshInstanceMiddleware], async () => {
                return context.response.empty();
            })).rejects.toThrow(/returned a different HttpResponse instance than `context\.response`/);
        });
    });
});
