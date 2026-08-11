import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
}

describe("MiddlewareResolver", () => {
    describe("resolve — bare class and instance references", () => {
        test("constructs a new middleware instance from a class reference", async () => {
            const middlewareResolver = new MiddlewareResolver();

            const resolvedMiddleware = await middlewareResolver.resolve(ExampleMiddleware);

            expect(resolvedMiddleware).toBeInstanceOf(ExampleMiddleware);
        });

        test("returns the same class-based middleware instance when one is provided", async () => {
            const middlewareResolver = new MiddlewareResolver();
            const middlewareInstance = new ExampleMiddleware();

            expect(await middlewareResolver.resolve(middlewareInstance)).toBe(middlewareInstance);
        });

        test("returns the same plain object middleware instance when one is provided", async () => {
            const middlewareResolver = new MiddlewareResolver();
            const plainObjectMiddleware = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(await middlewareResolver.resolve(plainObjectMiddleware)).toBe(plainObjectMiddleware);
        });

        test("rejects null middleware references", async () => {
            const middlewareResolver = new MiddlewareResolver();

            expect(middlewareResolver.resolve(null as unknown as MiddlewareReference)).rejects.toThrow(
                "Middleware must be a class constructor or an object instance with a handle() method."
            );
        });

        test("rejects primitive middleware references", async () => {
            const middlewareResolver = new MiddlewareResolver();

            expect(middlewareResolver.resolve("middleware" as unknown as MiddlewareReference)).rejects.toThrow(
                "Middleware must be a class constructor or an object instance with a handle() method."
            );
        });

        test("rejects objects without a handle method", async () => {
            const middlewareResolver = new MiddlewareResolver();

            expect(middlewareResolver.resolve({} as unknown as MiddlewareReference)).rejects.toThrow(
                "Middleware must be a class constructor or an object instance with a handle() method."
            );
        });

        test("a container-less resolver rejects a dependency-declaring class instead of constructing it with undefined dependencies", async () => {
            // The silent-bypass canary for the no-container path: without this
            // guard, a class whose constructor declares dependencies would be
            // built with every dependency `undefined` — no error at
            // construction, just a TypeError (or a guard quietly evaluating
            // against undefined) on the first request. Pin the wiring message
            // so this is the arity guard, not the class's own defences.
            class NeedsDatabaseMiddleware extends Middleware
            {
                public constructor(private readonly database: { name: string })
                {
                    super();
                    void this.database;
                }

                public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                }
            }

            const middlewareResolver = new MiddlewareResolver();

            expect(middlewareResolver.resolve(NeedsDatabaseMiddleware)).rejects.toThrow(
                "declares constructor parameters, but this resolver has no service container"
            );
        });
    });

    describe("resolve — BoundMiddlewareReference (middleware params)", () => {
        test("resolves a BoundMiddlewareReference to a MiddlewareContract wrapper", async () => {
            class ParamMiddleware extends Middleware
            {
                public handle(_context: Context, next: MiddlewareNext, _limit: number = 60): Promise<HttpResponse>
                {
                    return next();
                }
            }

            const boundRef = ParamMiddleware.with(100);
            const middlewareResolver = new MiddlewareResolver();
            const resolved = await middlewareResolver.resolve(boundRef);

            expect(resolved).not.toBeInstanceOf(ParamMiddleware);
            expect(typeof resolved.handle).toBe("function");
        });

        test("params are spread into handle() when the bound ref is invoked", async () => {
            const capturedParams: unknown[] = [];

            class CapturingMiddleware extends Middleware
            {
                public async handle(_context: Context, next: MiddlewareNext, limit: number, window: string): Promise<HttpResponse>
                {
                    capturedParams.push(limit, window);
                    return next();
                }
            }

            const context = createRequestContext("/");
            const boundRef = CapturingMiddleware.with(30, '30s');
            const resolved = await new MiddlewareResolver().resolve(boundRef);

            await resolved.handle(context, async () => context.response.empty());

            expect(capturedParams).toEqual([30, '30s']);
        });

        test("each resolve call produces a fresh middleware instance for the bound ref", async () => {
            class TrackingMiddleware extends Middleware
            {
                public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
            }

            const boundRef = TrackingMiddleware.with();
            const resolver = new MiddlewareResolver();

            const firstWrapper = await resolver.resolve(boundRef);
            const secondWrapper = await resolver.resolve(boundRef);

            expect(firstWrapper).not.toBe(secondWrapper);
        });
    });

    describe("resolve — constructor DI via ServiceContainer", () => {
        test("resolves a class through the container when one is provided", async () => {
            const container = createTestServiceContainer();
            let factoryCalled = false;

            container.bindFactory(ExampleMiddleware, async () => {
                factoryCalled = true;
                return new ExampleMiddleware();
            });

            const resolver = new MiddlewareResolver(container);
            await resolver.resolve(ExampleMiddleware);

            expect(factoryCalled).toBe(true);
        });

        test("the factory-produced instance is the one returned by resolve()", async () => {
            const container = createTestServiceContainer();
            const specificInstance = new ExampleMiddleware();

            container.bindFactory(ExampleMiddleware, async () => specificInstance);

            const resolver = new MiddlewareResolver(container);
            const resolved = await resolver.resolve(ExampleMiddleware);

            expect(resolved).toBe(specificInstance);
        });

        test("resolves a BoundMiddlewareReference class through the container", async () => {
            class ParamMiddleware extends Middleware
            {
                public handle(_context: Context, next: MiddlewareNext, _limit: number = 60): Promise<HttpResponse>
                {
                    return next();
                }
            }

            const container = createTestServiceContainer();
            let factoryCalled = false;

            container.bindFactory(ParamMiddleware, async () => {
                factoryCalled = true;
                return new ParamMiddleware();
            });

            const resolver = new MiddlewareResolver(container);
            await resolver.resolve(ParamMiddleware.with(10));

            expect(factoryCalled).toBe(true);
        });

        test("params are still spread into handle() even when the instance came from the container", async () => {
            class ServiceParamMiddleware extends Middleware
            {
                public async handle(context: Context, next: MiddlewareNext, limit: number, window: string): Promise<HttpResponse>
                {
                    context.set("resolvedLimit", limit);
                    context.set("resolvedWindow", window);
                    return next();
                }
            }

            const container = createTestServiceContainer();
            container.bindFactory(ServiceParamMiddleware, async () => new ServiceParamMiddleware());

            const context = createRequestContext("/");
            const resolver = new MiddlewareResolver(container);
            const wrapper = await resolver.resolve(ServiceParamMiddleware.with(99, '5m'));

            await wrapper.handle(context, async () => context.response.empty());

            expect(context.get<number>("resolvedLimit")).toBe(99);
            expect(context.get<string>("resolvedWindow")).toBe('5m');
        });

        test("falls back to new() for an unbound class when the container has no entry for it", async () => {
            const container = createTestServiceContainer();
            const resolver = new MiddlewareResolver(container);

            const resolved = await resolver.resolve(ExampleMiddleware);

            expect(resolved).toBeInstanceOf(ExampleMiddleware);
        });

        test("plain object instances are returned as-is regardless of whether a container is provided", async () => {
            const container = createTestServiceContainer();
            const plainInstance = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); },
            } satisfies MiddlewareContract;

            const resolver = new MiddlewareResolver(container);

            expect(await resolver.resolve(plainInstance)).toBe(plainInstance);
        });

        test("constructor injection supplies dependencies to the middleware instance", async () => {
            class DatabaseService
            {
                public readonly name: string = "test-db";
            }

            class DependencyAwareMiddleware extends Middleware
            {
                public readonly database: DatabaseService;

                public constructor(database: DatabaseService)
                {
                    super();
                    this.database = database;
                }

                public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    context.set("dbName", this.database.name);
                    return next();
                }
            }

            const injectedDatabase = new DatabaseService();
            const container = createTestServiceContainer();

            container.bindFactory(DependencyAwareMiddleware, async () => {
                return new DependencyAwareMiddleware(injectedDatabase);
            });

            const context = createRequestContext("/");
            const resolver = new MiddlewareResolver(container);
            const resolved = await resolver.resolve(DependencyAwareMiddleware);

            await resolved.handle(context, async () => context.response.empty());

            expect(context.get<string>("dbName")).toBe("test-db");
        });
    });
});
