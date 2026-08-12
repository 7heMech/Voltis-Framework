import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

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
        throw new Error(
            `Unresolved middleware key "${value}" encountered in route middleware stack. ` +
            `Router.compile() must be called before dispatching routes.`
        );
    }

    return value as MiddlewareReference;
}
