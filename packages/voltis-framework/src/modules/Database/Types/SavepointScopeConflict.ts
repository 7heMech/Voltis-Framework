/**
 * Which savepoint-scope rule a refused piece of work broke — the
 * `conflict` a `SavepointScopeConflictError` carries.
 */
export const SavepointScopeConflict = {
    /**
     * Work came from outside the innermost open scope: a sibling
     * under `Promise.all`, or the code that opened the scope without
     * awaiting it.
     */
    OutsideOpenScope: "outside-open-scope",

    /** Work came from a scope that has already rolled back, or was rolled back with the scope around it. */
    ScopeEnded: "scope-ended",

    /** A scope finished while a scope inside it was still open. */
    ChildScopeOpen: "child-scope-open",

    /** The transaction was asked to commit while a scope was still open. */
    ScopeOpenAtCommit: "scope-open-at-commit",
} as const;

export type SavepointScopeConflict = typeof SavepointScopeConflict[keyof typeof SavepointScopeConflict];
