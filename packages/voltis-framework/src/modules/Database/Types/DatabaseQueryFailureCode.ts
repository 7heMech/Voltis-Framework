/**
 * The closed set of `code` literals a `QueryExecutionError` — or one
 * of its typed SQLSTATE subclasses — can carry. The base class
 * declares its `code` as this union (its own instances always carry
 * `"database-query-failed"`, but a `DeadlockDetectedError` IS a
 * `QueryExecutionError`, so the base's declaration must admit the
 * subclass literals), and each subclass narrows to its own literal —
 * keeping `===` and `switch` narrowing intact for callers typed
 * against the codes.
 */
export type DatabaseQueryFailureCode =
    | "database-query-failed"
    | "database-deadlock-detected"
    | "database-serialization-failure"
    | "database-statement-timeout"
    | "database-lock-not-available"
    | "database-unique-violation";
