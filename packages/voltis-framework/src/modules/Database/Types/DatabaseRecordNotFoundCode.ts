/**
 * The closed set of `code` literals a `RecordNotFoundError` — or its
 * typed subclass — can carry. The base class declares its `code` as
 * this union (its own instances always carry
 * `"database-record-not-found"`, but an `EntityNotFoundError` IS a
 * `RecordNotFoundError`, so the base's declaration must admit the
 * subclass literal), and the subclass narrows to its own — keeping
 * `===` and `switch` narrowing intact for callers typed against the
 * codes.
 */
export type DatabaseRecordNotFoundCode =
    | "database-record-not-found"
    | "database-entity-not-found";
