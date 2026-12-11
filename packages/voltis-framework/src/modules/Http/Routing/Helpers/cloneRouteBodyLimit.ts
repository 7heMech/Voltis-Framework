import type { RouteBodyLimit } from "#voltis/modules/Http/Routing/Types/RouteBodyLimit";

/**
 * An independent copy of a route's body-limit holder — group inheritance
 * clones the group's state into each route (and child group) so a
 * `.maxBodySize(...)` on one can never leak into siblings.
 */
export function cloneRouteBodyLimit(routeBodyLimit: RouteBodyLimit): RouteBodyLimit
{
    return {
        maxBytes: routeBodyLimit.maxBytes,
    };
}
