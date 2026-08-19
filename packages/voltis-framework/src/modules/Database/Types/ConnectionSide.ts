/**
 * The two sides a connection entry can split into: each side
 * gets its own pool, verbs route by semantics (`select` → read;
 * writes → write), and explicit `db().read` / `db().write` pins win
 * over everything. An entry with no split owns exactly one pool,
 * which reports as the `write` side.
 *
 * The `as const` + derived-union pattern (matching `HttpMethod`) means
 * both styles type-check at every call site: `ConnectionSide.Read` and
 * the bare literal `"read"`.
 */
export const ConnectionSide = {
    Read: "read",
    Write: "write",
} as const;

export type ConnectionSide = typeof ConnectionSide[keyof typeof ConnectionSide];
