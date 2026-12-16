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
});
