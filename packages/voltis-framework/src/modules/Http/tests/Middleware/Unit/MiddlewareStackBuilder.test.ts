import { describe, expect, test } from "bun:test";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "#voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { MiddlewareStackBuilder } from "#voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    resolveMiddlewareIdentity,
    type MiddlewareReference,
} from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { createEmptyRouteMiddlewareDefinition } from "#voltis/modules/Http/Routing/Helpers/createEmptyRouteMiddlewareDefinition";
import { createRouteDefinition } from "#voltis/modules/Testing/Internal/Http/RoutingTestHelpers";

/**
 * The middleware stacks a request runs: their order (before middleware as
 * registered, after middleware reversed), the exclusions a route declares,
 * and the stacks the builder keeps so it does not build them again on
 * every request. A kept stack must never go stale, so this file also pins
 * when one is built again: the global stack after any registration, and a
 * route's stack on every call until the router has frozen its middleware.
 */

class FirstBeforeMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class SecondBeforeMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class FirstAfterMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class SecondAfterMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class ClassIdentityMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

function createPlainObjectMiddleware(): MiddlewareContract
{
    return {
        handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
        {
            return next();
        },
    };
}

function createRouteDefinitionWithMiddleware(
    before: MiddlewareReference[] = [],
    after: MiddlewareReference[] = [],
    excluded = createEmptyRouteMiddlewareDefinition().excluded
)
{
    return createRouteDefinition(HttpMethod.GET, "/middleware", {
        middleware: {
            before: before,
            after: after,
            excluded: excluded,
        },
    });
}

describe("MiddlewareStackBuilder", () => {
    describe("buildGlobalMiddlewareStack", () => {
        test("keeps before middleware in registration order and reverses after middleware", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const middlewareStackBuilder = new MiddlewareStackBuilder();

            middlewareGlobalRegistry.registerBeforeMiddleware(FirstBeforeMiddleware, SecondBeforeMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(FirstAfterMiddleware, SecondAfterMiddleware);

            expect(middlewareStackBuilder.buildGlobalMiddlewareStack(middlewareGlobalRegistry)).toEqual([
                FirstBeforeMiddleware,
                SecondBeforeMiddleware,
                SecondAfterMiddleware,
                FirstAfterMiddleware,
            ]);
        });

        test("filters excluded middleware identities from both global stacks", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const middlewareStackBuilder = new MiddlewareStackBuilder();
            const classBasedInstance = new ClassIdentityMiddleware();
            const plainObjectMiddleware = createPlainObjectMiddleware();

            middlewareGlobalRegistry.registerBeforeMiddleware(FirstBeforeMiddleware, classBasedInstance);
            middlewareGlobalRegistry.registerAfterMiddleware(FirstAfterMiddleware, plainObjectMiddleware);

            const excludedMiddlewareIdentities = [
                resolveMiddlewareIdentity(classBasedInstance),
                resolveMiddlewareIdentity(plainObjectMiddleware),
            ];

            expect(
                middlewareStackBuilder.buildGlobalMiddlewareStack(
                    middlewareGlobalRegistry,
                    excludedMiddlewareIdentities
                )
            ).toEqual([
                FirstBeforeMiddleware,
                FirstAfterMiddleware,
            ]);
        });
    });

    describe("buildRouteMiddlewareStack", () => {
        test("keeps route before middleware in registration order and reverses route after middleware", () => {
            const middlewareStackBuilder = new MiddlewareStackBuilder();
            const routeDefinition = createRouteDefinitionWithMiddleware(
                [FirstBeforeMiddleware, SecondBeforeMiddleware],
                [FirstAfterMiddleware, SecondAfterMiddleware]
            );

            expect(middlewareStackBuilder.buildRouteMiddlewareStack(routeDefinition)).toEqual([
                FirstBeforeMiddleware,
                SecondBeforeMiddleware,
                SecondAfterMiddleware,
                FirstAfterMiddleware,
            ]);
        });

        test("filters excluded route middleware identities for class-based and plain object middleware", () => {
            const middlewareStackBuilder = new MiddlewareStackBuilder();
            const classBasedInstance = new ClassIdentityMiddleware();
            const plainObjectMiddleware = createPlainObjectMiddleware();
            const routeDefinition = createRouteDefinitionWithMiddleware(
                [FirstBeforeMiddleware, classBasedInstance],
                [FirstAfterMiddleware, plainObjectMiddleware],
                [
                    resolveMiddlewareIdentity(classBasedInstance),
                    resolveMiddlewareIdentity(plainObjectMiddleware),
                ]
            );

            expect(middlewareStackBuilder.buildRouteMiddlewareStack(routeDefinition)).toEqual([
                FirstBeforeMiddleware,
                FirstAfterMiddleware,
            ]);
        });
    });

    describe("keeping built stacks", () => {
        test("hands every later request the global stack it built first, frozen so no request can change it", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const middlewareStackBuilder = new MiddlewareStackBuilder();

            middlewareGlobalRegistry.registerBeforeMiddleware(FirstBeforeMiddleware);

            const firstStack = middlewareStackBuilder.buildGlobalMiddlewareStack(middlewareGlobalRegistry);
            const laterStack = middlewareStackBuilder.buildGlobalMiddlewareStack(middlewareGlobalRegistry);

            expect(laterStack).toBe(firstStack);
            expect(Object.isFrozen(firstStack)).toBe(true);
        });

        test("builds the global stack again after a registration, so middleware registered late still runs", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const middlewareStackBuilder = new MiddlewareStackBuilder();

            middlewareGlobalRegistry.registerBeforeMiddleware(FirstBeforeMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(FirstAfterMiddleware);
            middlewareStackBuilder.buildGlobalMiddlewareStack(middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(SecondBeforeMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(SecondAfterMiddleware);

            expect(middlewareStackBuilder.buildGlobalMiddlewareStack(middlewareGlobalRegistry)).toEqual([
                FirstBeforeMiddleware,
                SecondBeforeMiddleware,
                SecondAfterMiddleware,
                FirstAfterMiddleware,
            ]);
        });

        test("a stack with exclusions leaves the kept global stack whole for the routes that exclude nothing", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const middlewareStackBuilder = new MiddlewareStackBuilder();

            middlewareGlobalRegistry.registerBeforeMiddleware(FirstBeforeMiddleware, SecondBeforeMiddleware);
            const fullStack = middlewareStackBuilder.buildGlobalMiddlewareStack(middlewareGlobalRegistry);

            const stackWithout = middlewareStackBuilder.buildGlobalMiddlewareStack(
                middlewareGlobalRegistry,
                [resolveMiddlewareIdentity(SecondBeforeMiddleware)]
            );

            expect(stackWithout).toEqual([FirstBeforeMiddleware]);
            expect(middlewareStackBuilder.buildGlobalMiddlewareStack(middlewareGlobalRegistry)).toBe(fullStack);
            expect(fullStack).toEqual([FirstBeforeMiddleware, SecondBeforeMiddleware]);
        });

        test("keeps a route's stack once the route's middleware is frozen, as the router's compile leaves it", () => {
            const middlewareStackBuilder = new MiddlewareStackBuilder();
            const routeDefinition = createRouteDefinitionWithMiddleware([FirstBeforeMiddleware], [FirstAfterMiddleware]);

            Object.freeze(routeDefinition.metadata.middleware.before);
            Object.freeze(routeDefinition.metadata.middleware.after);
            Object.freeze(routeDefinition.metadata.middleware.excluded);
            Object.freeze(routeDefinition.metadata.middleware);

            const firstStack = middlewareStackBuilder.buildRouteMiddlewareStack(routeDefinition);

            expect(middlewareStackBuilder.buildRouteMiddlewareStack(routeDefinition)).toBe(firstStack);
            expect(Object.isFrozen(firstStack)).toBe(true);
        });

        test("builds a route's stack afresh until its middleware is frozen, so middleware added before compile is in it", () => {
            // `.middleware()` on a route adds to its list until the router
            // compiles. A stack kept from before that would leave the
            // added middleware out of every request.
            const middlewareStackBuilder = new MiddlewareStackBuilder();
            const routeDefinition = createRouteDefinitionWithMiddleware([FirstBeforeMiddleware]);

            middlewareStackBuilder.buildRouteMiddlewareStack(routeDefinition);
            routeDefinition.metadata.middleware.before.push(SecondBeforeMiddleware);

            expect(middlewareStackBuilder.buildRouteMiddlewareStack(routeDefinition)).toEqual([
                FirstBeforeMiddleware,
                SecondBeforeMiddleware,
            ]);
        });
    });
});
