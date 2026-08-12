/**
 * Per-route request-body size limit holder. `maxBytes: null` (the
 * default) inherits the global `http.maxBodySize`; a route's
 * `.maxBodySize(...)` (or a group's `maxBodySize` option) sets a
 * positive byte count that may be stricter OR larger than the global —
 * larger overrides raise the `Bun.serve` transport ceiling at boot.
 *
 * Mutable by design pre-compilation (the route builder mutates the same
 * holder stored in the route's metadata, exactly like the CORS
 * definition); `Router.compile()` freezes it. Constructed and cloned via
 * the `Helpers/` factories so group inheritance never shares one holder
 * between routes.
 */
export type RouteBodyLimit = {
    maxBytes: number | null;
};
