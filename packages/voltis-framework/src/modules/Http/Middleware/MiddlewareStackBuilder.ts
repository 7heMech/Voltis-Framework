import type { MiddlewareIdentity, MiddlewareReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { resolveMiddlewareIdentity } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { RouteDefinition } from "#voltis/modules/Http/Routing/Types/RouteDefinition";
import { asResolvedMiddlewareReference } from "#voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareReference";
import { asResolvedMiddlewareIdentity } from "#voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareIdentity";

export class MiddlewareStackBuilder
{
    public buildGlobalMiddlewareStack(
        middlewareGlobalRegistry: MiddlewareGlobalRegistry,
        excludedMiddlewareIdentities: readonly MiddlewareIdentity[] = []
    ): MiddlewareReference[]
    {
        if (excludedMiddlewareIdentities.length === 0)
        {
            return [
                ...middlewareGlobalRegistry.beforeMiddleware,
                ...[...middlewareGlobalRegistry.afterMiddleware].reverse(),
            ];
        }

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

    public buildRouteMiddlewareStack(routeDefinition: RouteDefinition): MiddlewareReference[]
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
