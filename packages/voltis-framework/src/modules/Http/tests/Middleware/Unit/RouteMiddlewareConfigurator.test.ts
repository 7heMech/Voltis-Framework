import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import { RouteCorsMode, createInheritedRouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import { createEmptyRouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import { defineMiddlewareGroups } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import { defineMiddlewareAliases } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class AnotherMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

const TestGroup = defineMiddlewareGroups("Web", "Api");
const TestAlias = defineMiddlewareAliases("Auth", "Throttle");

class TestRouteMiddlewareConfigurator extends RouteMiddlewareConfigurator
{
    public constructor(routeMutationGuard: RouteMutationGuard)
    {
        super(
            createEmptyRouteMiddlewareDefinition(),
            createInheritedRouteCorsDefinition(),
            [],
            routeMutationGuard
        );
    }

    public get middlewareDefinition()
    {
        return this.routeMiddlewareDefinition;
    }

    public get corsDefinition()
    {
        return this.routeCorsDefinition;
    }
}

describe("RouteMiddlewareConfigurator", () => {
    describe("fluent middleware mutation methods", () => {
        test("middleware() adds references to the before stack and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.middleware(ExampleMiddleware);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.middlewareDefinition.before).toEqual([ExampleMiddleware]);
        });

        test("middleware() accepts and stores a MiddlewareGroupKey alongside class references", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.middleware(TestGroup.Web, ExampleMiddleware);

            // The group key is stored as-is (a branded string) — expansion happens later at compile.
            expect(configurator.middlewareDefinition.before).toEqual([TestGroup.Web, ExampleMiddleware]);
            expect(configurator.middlewareDefinition.before[0]).toBe("Web");
        });

        test("middleware() accepts and stores a MiddlewareAliasKey", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.middleware(TestAlias.Auth);

            expect(configurator.middlewareDefinition.before).toEqual([TestAlias.Auth]);
            expect(configurator.middlewareDefinition.before[0]).toBe("Auth");
        });

        test("afterMiddleware() adds references to the after stack and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.afterMiddleware(ExampleMiddleware);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.middlewareDefinition.after).toEqual([ExampleMiddleware]);
        });

        test("withoutMiddleware() stores resolved identities for direct class references", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });
            const plainObjectMiddleware = {
                handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            };

            configurator.withoutMiddleware(new ExampleMiddleware(), plainObjectMiddleware);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.middlewareDefinition.excluded).toHaveLength(2);
            expect(configurator.middlewareDefinition.excluded[0]).toBe(ExampleMiddleware);
            expect(configurator.middlewareDefinition.excluded[1]).toBe(plainObjectMiddleware);
        });

        test("withoutMiddleware() stores a MiddlewareGroupKey as-is without resolving identity", () => {
            // Group keys cannot be resolved to identities at registration time — only at compile.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutMiddleware(TestGroup.Web);

            expect(configurator.middlewareDefinition.excluded).toEqual([TestGroup.Web]);
            expect(configurator.middlewareDefinition.excluded[0]).toBe("Web");
        });

        test("withoutMiddleware() stores a MiddlewareAliasKey as-is without resolving identity", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutMiddleware(TestAlias.Auth);

            expect(configurator.middlewareDefinition.excluded).toEqual([TestAlias.Auth]);
            expect(configurator.middlewareDefinition.excluded[0]).toBe("Auth");
        });

        test("withoutMiddleware() handles a mix of class references and group/alias keys in one call", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutMiddleware(ExampleMiddleware, TestGroup.Web, TestAlias.Auth);

            // Direct class reference is identity-resolved; keys are stored as strings.
            expect(configurator.middlewareDefinition.excluded).toHaveLength(3);
            expect(configurator.middlewareDefinition.excluded[0]).toBe(ExampleMiddleware);
            expect(configurator.middlewareDefinition.excluded[1]).toBe("Web");
            expect(configurator.middlewareDefinition.excluded[2]).toBe("Auth");
        });

        test("stops mutation when the route mutation guard throws", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                throw new Error("Routes are frozen.");
            });

            expect(() => {
                configurator.middleware(ExampleMiddleware);
            }).toThrow("Routes are frozen.");
            expect(configurator.middlewareDefinition.before).toEqual([]);
        });

        test("cors() stores a configured route CORS policy and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.cors({
                origins: ["http://frontend.voltis.test"],
                methods: ["GET"],
            });

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.corsDefinition.mode).toBe(RouteCorsMode.CONFIGURED);
            expect(configurator.corsDefinition.config).not.toBeNull();
        });

        test("withoutCors() disables inherited CORS and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.withoutCors();

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.corsDefinition.mode).toBe(RouteCorsMode.DISABLED);
            expect(configurator.corsDefinition.config).toBeNull();
        });
    });
});
