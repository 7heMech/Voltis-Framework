import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

export class RouteDefinitionBuilder extends RouteMiddlewareConfigurator
{
    public constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeMutationGuard: RouteMutationGuard
    )
    {
        super(routeMiddlewareDefinition, routeMutationGuard);
    }
}
