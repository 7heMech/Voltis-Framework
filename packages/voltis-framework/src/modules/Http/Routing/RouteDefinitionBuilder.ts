import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

export class RouteDefinitionBuilder extends RouteMiddlewareConfigurator
{
    public constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeCorsDefinition: RouteCorsDefinition,
        routeProduces: string[],
        routeBodyLimit: RouteBodyLimit,
        routeMutationGuard: RouteMutationGuard
    )
    {
        super(routeMiddlewareDefinition, routeCorsDefinition, routeProduces, routeBodyLimit, routeMutationGuard);
    }
}
