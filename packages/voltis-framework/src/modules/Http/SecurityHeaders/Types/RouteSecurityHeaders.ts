import type { RouteSecurityHeadersMode } from "#voltis/modules/Http/SecurityHeaders/Enums/RouteSecurityHeadersMode";

/**
 * The per-route security-headers metadata holder. `mode` stays mutable
 * until `Router.compile()` freezes route metadata — the route builder
 * flips it via `.withoutSecurityHeaders()`, the CORS pattern. Constructed
 * and cloned via the `Helpers/` factories so group inheritance never
 * shares one holder between routes.
 */
export type RouteSecurityHeadersDefinition = {
    mode: RouteSecurityHeadersMode;
};
