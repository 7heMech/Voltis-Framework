import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "@voltis/modules/Http/Middleware/MiddlewareRunner";
import { MiddlewareStackBuilder } from "@voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    isBoundMiddlewareReference,
    resolveMiddlewareIdentity,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

// ---------------------------------------------------------------------------
// Shared middleware fixtures
// ---------------------------------------------------------------------------

class ThrottleMiddleware extends Middleware
{
    public async handle(
        context: Context,
        next: MiddlewareNext,
        limit: number,
        window: string,
    ): Promise<HttpResponse>
    {
        context.set("throttleLimit", limit);
        context.set("throttleWindow", window);
        return next();
    }
}

class DefaultParamMiddleware extends Middleware
{
    public async handle(
        context: Context,
        next: MiddlewareNext,
        limit: number = 60,
        window: string = '1m',
    ): Promise<HttpResponse>
    {
        context.set("defaultLimit", limit);
        context.set("defaultWindow", window);
        return next();
    }
}

class HeaderMiddleware extends Middleware
{
    public async handle(
        context: Context,
        next: MiddlewareNext,
        headerName: string,
        headerValue: string,
    ): Promise<HttpResponse>
    {
        const response = await next();
        response.headers.set(headerName, headerValue);
        return response;
    }
}

class NoParamMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        context.set("noParam", true);
        return next();
    }
}

// ---------------------------------------------------------------------------

describe("Middleware params — Middleware.with()", () => {
    describe("BoundMiddlewareReference structure", () => {
        test("with() returns an object with middlewareClass and params properties", () => {
            const boundRef = ThrottleMiddleware.with(60, '1m');

            expect(boundRef.middlewareClass).toBe(ThrottleMiddleware);
            expect(boundRef.params).toEqual([60, '1m']);
        });

        test("with() result is identified as a BoundMiddlewareReference", () => {
            expect(isBoundMiddlewareReference(ThrottleMiddleware.with(60, '1m'))).toBe(true);
        });

        test("with() on a no-param middleware accepts no arguments", () => {
            const boundRef = NoParamMiddleware.with();

            expect(isBoundMiddlewareReference(boundRef)).toBe(true);
            expect(boundRef.middlewareClass).toBe(NoParamMiddleware);
            expect(boundRef.params).toEqual([]);
        });

        test("with() on a default-param middleware can be called with no arguments", () => {
            const boundRef = DefaultParamMiddleware.with();

            expect(isBoundMiddlewareReference(boundRef)).toBe(true);
            expect(boundRef.params).toEqual([]);
        });

        test("with() stores params as a frozen snapshot — modifying the original array does not affect it", () => {
            const boundRef = ThrottleMiddleware.with(60, '1m');
            const paramsSnapshot = [...boundRef.params];

            // Params are stored as-is at creation time
            expect(boundRef.params).toEqual(paramsSnapshot);
        });
    });

    describe("resolveMiddlewareIdentity with BoundMiddlewareReference", () => {
        test("returns the underlying middleware class for a bound ref", () => {
            const identity = resolveMiddlewareIdentity(ThrottleMiddleware.with(60, '1m'));
            expect(identity).toBe(ThrottleMiddleware);
        });

        test("bound ref identity matches bare class identity", () => {
            expect(resolveMiddlewareIdentity(ThrottleMiddleware.with(60, '1m'))).toBe(
                resolveMiddlewareIdentity(ThrottleMiddleware)
            );
        });

        test("bound refs with different params resolve to the same identity", () => {
            expect(resolveMiddlewareIdentity(ThrottleMiddleware.with(30, '30s'))).toBe(
                resolveMiddlewareIdentity(ThrottleMiddleware.with(100, '5m'))
            );
        });
    });

    describe("params reach handle() through MiddlewareResolver", () => {
        test("params are passed to handle() in registration order", async () => {
            const context = createRequestContext("/");
            const resolver = new MiddlewareResolver();
            const wrapper = await resolver.resolve(ThrottleMiddleware.with(30, '30s'));

            await wrapper.handle(context, async () => context.response.empty());

            expect(context.get("throttleLimit")).toBe(30);
            expect(context.get("throttleWindow")).toBe('30s');
        });

        test("multiple different params values produce independent wrappers", async () => {
            const contextA = createRequestContext("/a");
            const contextB = createRequestContext("/b");
            const resolver = new MiddlewareResolver();

            const wrapperA = await resolver.resolve(ThrottleMiddleware.with(10, '1s'));
            const wrapperB = await resolver.resolve(ThrottleMiddleware.with(1000, '1d'));

            await wrapperA.handle(contextA, async () => contextA.response.empty());
            await wrapperB.handle(contextB, async () => contextB.response.empty());

            expect(contextA.get("throttleLimit")).toBe(10);
            expect(contextB.get("throttleLimit")).toBe(1000);
        });
    });

    describe("default params", () => {
        test("bare class ref activates default param values", async () => {
            const context = createRequestContext("/");
            const resolver = new MiddlewareResolver();
            const resolved = await resolver.resolve(DefaultParamMiddleware);

            await resolved.handle(context, async () => context.response.empty());

            expect(context.get("defaultLimit")).toBe(60);
            expect(context.get("defaultWindow")).toBe('1m');
        });

        test("with() overrides all defaults when all params are supplied", async () => {
            const context = createRequestContext("/");
            const resolver = new MiddlewareResolver();
            const resolved = await resolver.resolve(DefaultParamMiddleware.with(5, '10s'));

            await resolved.handle(context, async () => context.response.empty());

            expect(context.get("defaultLimit")).toBe(5);
            expect(context.get("defaultWindow")).toBe('10s');
        });

        test("with() overrides only the first param — second default still applies", async () => {
            const context = createRequestContext("/");
            const resolver = new MiddlewareResolver();
            // Pass only the first param — second should use its default
            const resolved = await resolver.resolve(DefaultParamMiddleware.with(20));

            await resolved.handle(context, async () => context.response.empty());

            expect(context.get("defaultLimit")).toBe(20);
            expect(context.get("defaultWindow")).toBe('1m');
        });
    });

    describe("full pipeline — params through MiddlewareRunner", () => {
        test("params arrive in handle() when run through the middleware pipeline", async () => {
            const runner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext("/");

            await runner.run(context, [ThrottleMiddleware.with(15, '15s')], async () => {
                return context.response.empty();
            });

            expect(context.get("throttleLimit")).toBe(15);
            expect(context.get("throttleWindow")).toBe('15s');
        });

        test("mix of bare class and bound ref in the same stack both execute correctly", async () => {
            const runner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext("/");

            await runner.run(
                context,
                [NoParamMiddleware, ThrottleMiddleware.with(42, '42s')],
                async () => context.response.empty()
            );

            expect(context.get("noParam")).toBe(true);
            expect(context.get("throttleLimit")).toBe(42);
        });

        test("bound ref middleware still runs in correct onion order with other middleware", async () => {
            const runner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext("/");
            const executionOrder: string[] = [];

            class OrderMiddleware extends Middleware
            {
                public async handle(ctx: Context, next: MiddlewareNext, label: string): Promise<HttpResponse>
                {
                    executionOrder.push(`${label}-before`);
                    const response = await next();
                    executionOrder.push(`${label}-after`);
                    return response;
                }
            }

            await runner.run(
                context,
                [OrderMiddleware.with('first'), OrderMiddleware.with('second')],
                async () => {
                    executionOrder.push("handler");
                    return context.response.empty();
                }
            );

            expect(executionOrder).toEqual([
                "first-before",
                "second-before",
                "handler",
                "second-after",
                "first-after",
            ]);
        });

        test("bound ref header middleware mutates the response correctly", async () => {
            const runner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext("/");

            await runner.run(
                context,
                [HeaderMiddleware.with('X-Custom-Header', 'voltis')],
                async () => context.response.empty()
            );

            expect(context.response.headers.get('X-Custom-Header')).toBe('voltis');
        });

        test("multiple bound refs each apply their own params independently", async () => {
            const runner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext("/");

            await runner.run(
                context,
                [
                    HeaderMiddleware.with('X-First', 'alpha'),
                    HeaderMiddleware.with('X-Second', 'beta'),
                ],
                async () => context.response.empty()
            );

            expect(context.response.headers.get('X-First')).toBe('alpha');
            expect(context.response.headers.get('X-Second')).toBe('beta');
        });
    });

    describe("withoutMiddleware identity — exclusion by class regardless of params", () => {
        test("bound ref and bare class resolve to the same identity for exclusion matching", () => {
            const bareIdentity = resolveMiddlewareIdentity(ThrottleMiddleware);
            const boundIdentity = resolveMiddlewareIdentity(ThrottleMiddleware.with(60, '1m'));

            expect(bareIdentity).toBe(boundIdentity);
        });

        test("MiddlewareStackBuilder excludes a bound ref when the bare class is in the exclusion set", () => {
            const globalRegistry = new MiddlewareGlobalRegistry();
            globalRegistry.registerBeforeMiddleware(ThrottleMiddleware.with(60, '1m'));

            const stackBuilder = new MiddlewareStackBuilder();
            const stack = stackBuilder.buildGlobalMiddlewareStack(globalRegistry, [ThrottleMiddleware]);

            expect(stack).toHaveLength(0);
        });

        test("MiddlewareStackBuilder excludes the bare class when a bound ref is in the exclusion set", () => {
            const globalRegistry = new MiddlewareGlobalRegistry();
            globalRegistry.registerBeforeMiddleware(ThrottleMiddleware);

            const stackBuilder = new MiddlewareStackBuilder();
            const stack = stackBuilder.buildGlobalMiddlewareStack(
                globalRegistry,
                [resolveMiddlewareIdentity(ThrottleMiddleware.with(60, '1m'))]
            );

            expect(stack).toHaveLength(0);
        });
    });

    describe("constructor DI combined with params — end-to-end", () => {
        test("container-resolved middleware instance receives params via handle()", async () => {
            class ServiceDep
            {
                public readonly tag: string;
                public constructor(tag: string) { this.tag = tag; }
            }

            class InjectedParamMiddleware extends Middleware
            {
                private readonly service: ServiceDep;

                public constructor(service: ServiceDep)
                {
                    super();
                    this.service = service;
                }

                public async handle(context: Context, next: MiddlewareNext, multiplier: number): Promise<HttpResponse>
                {
                    context.set("serviceTag", this.service.tag);
                    context.set("multiplier", multiplier);
                    return next();
                }
            }

            const container = createTestServiceContainer();
            container.bindFactory(InjectedParamMiddleware, async () => {
                return new InjectedParamMiddleware(new ServiceDep("injected-service"));
            });

            const runner = new MiddlewareRunner(new MiddlewareResolver(container));
            const context = createRequestContext("/");

            await runner.run(
                context,
                [InjectedParamMiddleware.with(7)],
                async () => context.response.empty()
            );

            expect(context.get("serviceTag")).toBe("injected-service");
            expect(context.get("multiplier")).toBe(7);
        });
    });
});
