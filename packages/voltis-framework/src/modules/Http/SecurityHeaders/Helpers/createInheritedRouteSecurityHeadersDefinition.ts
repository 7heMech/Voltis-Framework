import { RouteSecurityHeadersMode } from "@voltis/modules/Http/SecurityHeaders/Enums/RouteSecurityHeadersMode";
import type { RouteSecurityHeadersDefinition } from "@voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";

/**
 * A fresh per-route security-headers holder in the starting state: inherit
 * the configured defaults. Every route and root group begins with one.
 */
export function createInheritedRouteSecurityHeadersDefinition(): RouteSecurityHeadersDefinition
{
    return {
        mode: RouteSecurityHeadersMode.INHERIT,
    };
}
