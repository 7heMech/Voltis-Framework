import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

/**
 * An independent copy of a route's middleware holder — group inheritance
 * clones the group's state into each route (and child group) so a
 * `.middleware(...)` or `.withoutMiddleware(...)` on one can never leak into
 * siblings. All three arrays are copied; their entries are references and
 * branded keys, matched by identity and never mutated.
 */
export function cloneRouteMiddlewareDefinition(
    routeMiddlewareDefinition: RouteMiddlewareDefinition
): RouteMiddlewareDefinition
{
    return {
        before: [...routeMiddlewareDefinition.before],
        after: [...routeMiddlewareDefinition.after],
        excluded: [...routeMiddlewareDefinition.excluded],
    };
}
