/**
 * The second argument of `.generatedAs(() => expression, options)`.
 * `stored: true` keeps the computed value on disk, where an index can
 * reach it; omitted, the column is virtual — computed on read, taking
 * no space — which is what Postgres 18 declares by default.
 */
export type GeneratedColumnOptions = {
    readonly stored?: boolean;
};
