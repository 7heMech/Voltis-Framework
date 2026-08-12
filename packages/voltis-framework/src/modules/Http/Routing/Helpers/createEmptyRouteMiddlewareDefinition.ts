import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

/**
 * A fresh per-route middleware holder in the starting state: nothing added
 * and nothing excluded, so only the kernel's global stack applies. Every
 * route and root group begins with one.
 */
export function createEmptyRouteMiddlewareDefinition(): RouteMiddlewareDefinition
{
    return {
        before: [],
        after: [],
        excluded: [],
    };
}
