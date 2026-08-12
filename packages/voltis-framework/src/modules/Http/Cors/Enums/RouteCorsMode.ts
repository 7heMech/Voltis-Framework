/**
 * A route's CORS stance, carried on its metadata: `inherit` applies the
 * global `config/cors.ts` policy (the starting state of every route),
 * `configured` — set via `.cors(...)` — applies the route's own normalised
 * policy, and `disabled` — set via `.withoutCors()` — skips CORS handling
 * for that route entirely.
 *
 * Follows the const-object + derived-union shape (`HttpMethod`,
 * `RouteSecurityHeadersMode`).
 */
export const RouteCorsMode = {
    INHERIT: "inherit",
    CONFIGURED: "configured",
    DISABLED: "disabled",
} as const;

export type RouteCorsMode = typeof RouteCorsMode[keyof typeof RouteCorsMode];
