import {
    resolveMiddlewareIdentity,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { CorsConfigurationNormaliser } from "@voltis/modules/Http/Cors/CorsConfigurationNormaliser";
import { RouteCorsMode, type RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import { isRouteMiddlewareKey } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

// A guard callback injected by the router to block mutations after route compilation.
export type RouteMutationGuard = () => void;

const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

export abstract class RouteMiddlewareConfigurator
{
    protected readonly routeMiddlewareDefinition: RouteMiddlewareDefinition;
    protected readonly routeCorsDefinition: RouteCorsDefinition;
    protected readonly routeMutationGuard: RouteMutationGuard;

    protected constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeCorsDefinition: RouteCorsDefinition,
        routeMutationGuard: RouteMutationGuard
    )
    {
        this.routeMiddlewareDefinition = routeMiddlewareDefinition;
        this.routeCorsDefinition = routeCorsDefinition;
        this.routeMutationGuard = routeMutationGuard;
    }

    public middleware(...middlewareReferences: MiddlewareRouteReference[]): this
    {
        this.routeMutationGuard();
        this.routeMiddlewareDefinition.before.push(...middlewareReferences);
        return this;
    }

    public afterMiddleware(...middlewareReferences: MiddlewareRouteReference[]): this
    {
        this.routeMutationGuard();
        this.routeMiddlewareDefinition.after.push(...middlewareReferences);
        return this;
    }

    public withoutMiddleware(...middlewareReferences: MiddlewareRouteReference[]): this
    {
        this.routeMutationGuard();

        for (const reference of middlewareReferences)
        {
            if (isRouteMiddlewareKey(reference))
            {
                // Group and alias keys are stored as-is and expanded during Router.compile().
                this.routeMiddlewareDefinition.excluded.push(reference);
            }
            else
            {
                this.routeMiddlewareDefinition.excluded.push(
                    resolveMiddlewareIdentity(reference as MiddlewareReference)
                );
            }
        }

        return this;
    }

    public cors(corsConfig: CorsConfig): this
    {
        this.routeMutationGuard();
        this.routeCorsDefinition.mode = RouteCorsMode.CONFIGURED;
        this.routeCorsDefinition.config = corsConfigurationNormaliser.normalise(corsConfig);
        return this;
    }

    public withoutCors(): this
    {
        this.routeMutationGuard();
        this.routeCorsDefinition.mode = RouteCorsMode.DISABLED;
        this.routeCorsDefinition.config = null;
        return this;
    }
}
