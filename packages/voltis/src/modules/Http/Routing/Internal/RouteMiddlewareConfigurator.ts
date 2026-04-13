import {
    resolveMiddlewareIdentity,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

// A guard callback injected by the router to block mutations after route compilation.
export type RouteMutationGuard = () => void;

export abstract class RouteMiddlewareConfigurator
{
    protected readonly routeMiddlewareDefinition: RouteMiddlewareDefinition;
    protected readonly routeMutationGuard: RouteMutationGuard;

    protected constructor(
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
                return resolveMiddlewareIdentity(middlewareReference);
            })
        );

        return this;
    }
}
