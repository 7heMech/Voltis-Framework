/**
 * A call that takes relation handles, named as the caller wrote it —
 * what a refusal it makes reports: a load (`with()`, `load()`), or a
 * filter (`whereHas()`, `whereDoesntHave()`, and a handle's own
 * `exists()` and `count()`).
 */
export type RelationCall =
    | "with()"
    | "load()"
    | "whereHas()"
    | "whereDoesntHave()"
    | "exists()"
    | "count()";
