import type { RouteInputTransformsDefinition } from "#voltis/modules/Http/Routing/Types/RouteInputTransforms";

/**
 * A fresh per-route input-transforms holder in the starting state: nothing
 * excluded, so the kernel's full `inputTransforms` stack applies. Every
 * route and root group begins with one.
 */
export function createEmptyRouteInputTransformsDefinition(): RouteInputTransformsDefinition
{
    return {
        excluded: [],
    };
}
