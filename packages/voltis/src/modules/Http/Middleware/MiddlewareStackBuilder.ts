import type { MiddlewareClass, MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { resolveMiddlewareClass } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";

export class MiddlewareStackBuilder
{
    public buildGlobalMiddlewareStack(
        middlewareGlobalRegistry: MiddlewareGlobalRegistry,
        excludedMiddlewareClasses: readonly MiddlewareClass[] = []
    ): MiddlewareReference[]
    {
        if (excludedMiddlewareClasses.length === 0)
        {
            return [
                ...middlewareGlobalRegistry.beforeMiddleware,
                ...[...middlewareGlobalRegistry.afterMiddleware].reverse(),
            ];
        }

        const exclusionSet = new Set(excludedMiddlewareClasses);

        return [
            ...middlewareGlobalRegistry.beforeMiddleware.filter(
                (middleware) => !exclusionSet.has(resolveMiddlewareClass(middleware))
            ),
            ...middlewareGlobalRegistry.afterMiddleware
                .filter((middleware) => !exclusionSet.has(resolveMiddlewareClass(middleware)))
                .reverse(),
        ];
    }

    public buildRouteMiddlewareStack(routeDefinition: RouteDefinition): MiddlewareReference[]
    {
        const excludedMiddlewareClasses = new Set(routeDefinition.metadata.middleware.excluded);

        const beforeMiddleware = routeDefinition.metadata.middleware.before.filter(
            (middleware) => !excludedMiddlewareClasses.has(resolveMiddlewareClass(middleware))
        );

        const afterMiddleware = routeDefinition.metadata.middleware.after.filter(
            (middleware) => !excludedMiddlewareClasses.has(resolveMiddlewareClass(middleware))
        );

        return [
            ...beforeMiddleware,
            ...afterMiddleware.reverse(),
        ];
    }
}
