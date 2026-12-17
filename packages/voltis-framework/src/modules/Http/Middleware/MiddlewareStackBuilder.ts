import type { MiddlewareIdentity, MiddlewareReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { resolveMiddlewareIdentity } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { RouteDefinition } from "#voltis/modules/Http/Routing/Types/RouteDefinition";
import { asResolvedMiddlewareReference } from "#voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareReference";
import { asResolvedMiddlewareIdentity } from "#voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareIdentity";

/**
 * Builds the middleware stacks a request runs, in the order they run, and
 * keeps each stack it builds, since the kernel and the router ask for the
 * same stacks on every request.
 *
 * A route's stack is kept once the router has compiled, which freezes the
 * route's middleware: before that, `.middleware()` can still add to it. The
 * global stack is kept with the registry's registration count, and is
 * built again when a registration raises the count. A kept stack is frozen,
 * since every request that reads it shares it.
 */
export class MiddlewareStackBuilder
{
    private readonly globalStacks: WeakMap<
        MiddlewareGlobalRegistry,
        { readonly registrationCount: number; readonly stack: readonly MiddlewareReference[] }
    > = new WeakMap();

    private readonly routeStacks: WeakMap<RouteDefinition, readonly MiddlewareReference[]> = new WeakMap();

    public buildGlobalMiddlewareStack(
        middlewareGlobalRegistry: MiddlewareGlobalRegistry,
        excludedMiddlewareIdentities: readonly MiddlewareIdentity[] = []
    ): readonly MiddlewareReference[]
    {
        if (excludedMiddlewareIdentities.length > 0)
        {
            return this.buildGlobalStackWithout(middlewareGlobalRegistry, excludedMiddlewareIdentities);
        }

        const keptStack = this.globalStacks.get(middlewareGlobalRegistry);

        if (keptStack !== undefined && keptStack.registrationCount === middlewareGlobalRegistry.registrationCount)
        {
            return keptStack.stack;
        }

        const globalStack = Object.freeze([
            ...middlewareGlobalRegistry.beforeMiddleware,
            ...[...middlewareGlobalRegistry.afterMiddleware].reverse(),
        ]);

        this.globalStacks.set(middlewareGlobalRegistry, {
            registrationCount: middlewareGlobalRegistry.registrationCount,
            stack: globalStack,
        });

        return globalStack;
    }

    public buildRouteMiddlewareStack(routeDefinition: RouteDefinition): readonly MiddlewareReference[]
    {
        const keptStack = this.routeStacks.get(routeDefinition);

        if (keptStack !== undefined)
        {
            return keptStack;
        }

        const routeStack = Object.freeze(this.buildRouteStackFrom(routeDefinition));

        if (Object.isFrozen(routeDefinition.metadata.middleware))
        {
            this.routeStacks.set(routeDefinition, routeStack);
        }

        return routeStack;
    }

    private buildGlobalStackWithout(
        middlewareGlobalRegistry: MiddlewareGlobalRegistry,
        excludedMiddlewareIdentities: readonly MiddlewareIdentity[]
    ): readonly MiddlewareReference[]
    {
        const exclusionSet = new Set(excludedMiddlewareIdentities);

        return [
            ...middlewareGlobalRegistry.beforeMiddleware.filter(
                (middleware) => !exclusionSet.has(resolveMiddlewareIdentity(middleware))
            ),
            ...middlewareGlobalRegistry.afterMiddleware
                .filter((middleware) => !exclusionSet.has(resolveMiddlewareIdentity(middleware)))
                .reverse(),
        ];
    }

    private buildRouteStackFrom(routeDefinition: RouteDefinition): MiddlewareReference[]
    {
        // Post-compile, all MiddlewareRouteReference entries in before/after/excluded have been
        // expanded to flat MiddlewareReference/MiddlewareIdentity values by Router.compile().
        // Both guards throw a clear error if a string key survived compilation.
        const excludedMiddlewareIdentities = new Set(
            routeDefinition.metadata.middleware.excluded.map(asResolvedMiddlewareIdentity)
        );

        const beforeMiddleware = routeDefinition.metadata.middleware.before
            .map(asResolvedMiddlewareReference)
            .filter((middleware) => !excludedMiddlewareIdentities.has(resolveMiddlewareIdentity(middleware)));

        const afterMiddleware = routeDefinition.metadata.middleware.after
            .map(asResolvedMiddlewareReference)
            .filter((middleware) => !excludedMiddlewareIdentities.has(resolveMiddlewareIdentity(middleware)));

        return [
            ...beforeMiddleware,
            ...afterMiddleware.reverse(),
        ];
    }
}
