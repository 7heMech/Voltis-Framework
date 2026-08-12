/**
 * Which of a route's two middleware lists an unexpanded group/alias key was
 * found in, once `Router.compile()` should already have expanded every key.
 * The two lists fail the same way but read differently in a diagnostic, so
 * `UnresolvedMiddlewareKeyError` names the one it caught.
 *
 * Values are the diagnostic phrase itself — they are interpolated straight
 * into the error message, so there is no second mapping table to drift from
 * this one.
 *
 * Follows the const-object + derived-union shape (`HttpMethod`,
 * `RouteCorsMode`).
 */
export const UnresolvedMiddlewareKeyLocation = {
    ROUTE_STACK: "route middleware stack",
    EXCLUDED_LIST: "excluded middleware list",
} as const;

export type UnresolvedMiddlewareKeyLocation =
    typeof UnresolvedMiddlewareKeyLocation[keyof typeof UnresolvedMiddlewareKeyLocation];
