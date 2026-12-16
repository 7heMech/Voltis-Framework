import type { RouteInputTransformsDefinition } from "#voltis/modules/Http/Routing/Types/RouteInputTransforms";

/**
 * An independent copy of a route's input-transforms holder — group
 * inheritance clones the group's state into each route (and child group) so
 * a `.withoutInputTransform(...)` on one can never leak into siblings. The
 * `excluded` array is copied; its entries are class references, matched by
 * identity and never mutated.
 */
export function cloneRouteInputTransformsDefinition(
    routeInputTransformsDefinition: RouteInputTransformsDefinition
): RouteInputTransformsDefinition
{
    return {
        excluded: [...routeInputTransformsDefinition.excluded],
    };
}
