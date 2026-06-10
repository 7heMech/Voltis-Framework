/**
 * Per-route request-body size limit holder. `maxBytes: null` (the
 * default) inherits the global `http.maxBodySize`; a route's
 * `.maxBodySize(...)` (or a group's `maxBodySize` option) sets a
 * positive byte count that may be stricter OR larger than the global —
 * larger overrides raise the `Bun.serve` transport ceiling at boot.
 *
 * Mutable by design pre-compilation (the route builder mutates the same
 * holder stored in the route's metadata, exactly like the CORS
 * definition); `Router.compile()` freezes it.
 */
export type RouteBodyLimit = {
    maxBytes: number | null;
};

export function createInheritedRouteBodyLimit(): RouteBodyLimit
{
    return {
        maxBytes: null,
    };
}

export function cloneRouteBodyLimit(routeBodyLimit: RouteBodyLimit): RouteBodyLimit
{
    return {
        maxBytes: routeBodyLimit.maxBytes,
    };
}
