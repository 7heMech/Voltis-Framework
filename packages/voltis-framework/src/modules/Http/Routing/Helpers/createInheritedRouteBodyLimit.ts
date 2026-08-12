import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";

/**
 * A fresh per-route body-limit holder in the starting state: inherit the
 * global `http.maxBodySize`. Every route and root group begins with one.
 */
export function createInheritedRouteBodyLimit(): RouteBodyLimit
{
    return {
        maxBytes: null,
    };
}
