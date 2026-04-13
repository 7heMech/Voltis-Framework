import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { resolveMiddlewareClass } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";

export class MiddlewareStackBuilder
{
    public buildGlobalMiddlewareStack(middlewareGlobalRegistry: MiddlewareGlobalRegistry): MiddlewareReference[]
    {
        return [
            ...middlewareGlobalRegistry.beforeMiddleware,
            ...middlewareGlobalRegistry.afterMiddleware,
        ];
    }

    public buildRouteMiddlewareStack(routeDefinition: RouteDefinition): MiddlewareReference[]
    {
        const excludedMiddlewareClasses = new Set(routeDefinition.metadata.middleware.excluded);

        const beforeMiddleware = routeDefinition.metadata.middleware.before.filter((middlewareReference) => {
            return !excludedMiddlewareClasses.has(resolveMiddlewareClass(middlewareReference));
        });

        const afterMiddleware = routeDefinition.metadata.middleware.after.filter((middlewareReference) => {
            return !excludedMiddlewareClasses.has(resolveMiddlewareClass(middlewareReference));
        });

        return [
            ...beforeMiddleware,
            ...afterMiddleware,
        ];
    }
}
