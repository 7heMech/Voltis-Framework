import type { MiddlewareIdentity, MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { resolveMiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";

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
        const excludedMiddlewareIdentities = new Set(routeDefinition.metadata.middleware.excluded);

        const beforeMiddleware = routeDefinition.metadata.middleware.before.filter(
            (middleware) => !excludedMiddlewareIdentities.has(resolveMiddlewareIdentity(middleware))
        );

        const afterMiddleware = routeDefinition.metadata.middleware.after.filter(
            (middleware) => !excludedMiddlewareIdentities.has(resolveMiddlewareIdentity(middleware))
        );

        return [
            ...beforeMiddleware,
            ...afterMiddleware.reverse(),
        ];
    }
}
