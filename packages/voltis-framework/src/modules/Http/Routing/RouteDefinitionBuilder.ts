import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

export class RouteDefinitionBuilder extends RouteMiddlewareConfigurator
{
    public constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeCorsDefinition: RouteCorsDefinition,
        routeProduces: string[],
        routeMutationGuard: RouteMutationGuard
    )
    {
        super(routeMiddlewareDefinition, routeCorsDefinition, routeProduces, routeMutationGuard);
    }
}
