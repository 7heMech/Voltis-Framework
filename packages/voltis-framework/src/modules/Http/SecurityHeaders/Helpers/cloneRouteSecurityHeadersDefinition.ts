import type { RouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";

/**
 * An independent copy of a route's security-headers holder — group
 * inheritance clones the group's state into each route (and child group)
 * so a `.withoutSecurityHeaders()` on one can never leak into siblings.
 */
export function cloneRouteSecurityHeadersDefinition(
    routeSecurityHeadersDefinition: RouteSecurityHeadersDefinition
): RouteSecurityHeadersDefinition
{
    return {
        mode: routeSecurityHeadersDefinition.mode,
    };
}
