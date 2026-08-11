/**
 * A route's security-header stance, carried on its metadata: `inherit`
 * stamps the configured defaults (the starting state of every route), and
 * `disabled` — set via `.withoutSecurityHeaders()` — stamps nothing for
 * that route, error renders included.
 *
 * Follows the const-object + derived-union shape (`HttpMethod`,
 * `RouteCorsMode`).
 */
export const RouteSecurityHeadersMode = {
    INHERIT: "inherit",
    DISABLED: "disabled",
} as const;

export type RouteSecurityHeadersMode = typeof RouteSecurityHeadersMode[keyof typeof RouteSecurityHeadersMode];
