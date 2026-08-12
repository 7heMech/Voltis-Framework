import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";
import { UnresolvedMiddlewareKeyLocation } from "@voltis/modules/Http/Routing/Enums/UnresolvedMiddlewareKeyLocation";
import { UnresolvedMiddlewareKeyError } from "@voltis/modules/Http/Routing/Errors/UnresolvedMiddlewareKeyError";

/**
 * Post-compile cast: asserts that a route middleware entry is a resolved
 * `MiddlewareReference`. Used by `MiddlewareStackBuilder` once
 * `Router.compile()` guarantees every group and alias key has been expanded,
 * so an unexpanded key surfaces as a clear error rather than a reference
 * that silently fails to match.
 */
export function asResolvedMiddlewareReference(value: MiddlewareRouteReference): MiddlewareReference
{
    if (typeof value === "string")
    {
        throw new UnresolvedMiddlewareKeyError(value, UnresolvedMiddlewareKeyLocation.ROUTE_STACK);
    }

    return value as MiddlewareReference;
}
