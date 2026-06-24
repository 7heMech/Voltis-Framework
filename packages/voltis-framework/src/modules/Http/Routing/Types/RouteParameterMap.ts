/**
 * A value usable as a route parameter or an appended query-string parameter.
 * Coerced to its string form during URL generation.
 */
export type RouteParameterValue = string | number | boolean;

/**
 * Parameters supplied to URL generation. Keys matching the route's path
 * parameters (and its `wildcard` / `greedyWildcard` captures) are substituted
 * into the path; any leftover keys are appended as query-string parameters,
 * sorted for deterministic output.
 */
export type RouteParameterMap = Record<string, RouteParameterValue>;
