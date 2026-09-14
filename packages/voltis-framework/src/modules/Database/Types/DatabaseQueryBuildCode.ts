/**
 * The closed set of `code` literals a `QueryBuildError` — or its typed
 * subclass — can carry. The base class declares its `code` as this
 * union (its own instances always carry `"database-query-build-invalid"`,
 * but a `CursorDirectionError` IS a `QueryBuildError`, so the base's
 * declaration must admit the subclass literal), and the subclass narrows
 * to its own — keeping `===` and `switch` narrowing intact for callers
 * typed against the codes.
 */
export type DatabaseQueryBuildCode =
    | "database-query-build-invalid"
    | "database-cursor-direction";
