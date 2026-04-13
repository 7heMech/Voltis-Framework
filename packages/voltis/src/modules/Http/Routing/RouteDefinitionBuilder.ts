import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import {
    resolveMiddlewareClass,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

// A guard callback injected by the router to block mutations after route compilation.
type RouteMutationGuard = () => void;

export class RouteDefinitionBuilder
{
    private readonly routeMiddlewareDefinition: RouteMiddlewareDefinition;
    private readonly routeMutationGuard: RouteMutationGuard;

    public constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeMutationGuard: RouteMutationGuard
    )
    {
        this.routeMiddlewareDefinition = routeMiddlewareDefinition;
        this.routeMutationGuard = routeMutationGuard;
    }

    public middleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.routeMutationGuard();
        this.routeMiddlewareDefinition.before.push(...middlewareReferences);
        return this;
    }

    public afterMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.routeMutationGuard();
        this.routeMiddlewareDefinition.after.push(...middlewareReferences);
        return this;
    }

    public withoutMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.routeMutationGuard();
        this.routeMiddlewareDefinition.excluded.push(
            ...middlewareReferences.map((middlewareReference) => {
                return resolveMiddlewareClass(middlewareReference);
            })
        );

        return this;
    }
}
