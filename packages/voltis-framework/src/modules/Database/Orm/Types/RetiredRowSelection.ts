/**
 * Which retired rows a repository's reads return, on a table with the
 * `softDeletes` option: `left-out`, as every repository reads; or, on a
 * view made with `withTrashed()` or `onlyTrashed()`, `included` or
 * `only`.
 */
export type RetiredRowSelection = "left-out" | "included" | "only";
