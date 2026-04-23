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

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class TestRouteMiddlewareConfigurator extends RouteMiddlewareConfigurator
{
    public constructor(routeMutationGuard: RouteMutationGuard)
    {
        super(
            createEmptyRouteMiddlewareDefinition(),
            createInheritedRouteCorsDefinition(),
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

        test("afterMiddleware() adds references to the after stack and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.afterMiddleware(ExampleMiddleware);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.middlewareDefinition.after).toEqual([ExampleMiddleware]);
        });

        test("withoutMiddleware() stores resolved identities and calls the mutation guard", () => {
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
