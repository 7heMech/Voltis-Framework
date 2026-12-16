import type { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";

/** The kind of work a savepoint-scope conflict refused. */
export type SavepointScopeWork =
    | "statement"
    | "stream"
    | "savepoint scope"
    | "hook"
    | "queue push"
    | "after-commit work"
    | "rollback listener"
    | "unit-of-work change";

/**
 * What a `SavepointScopeConflictError` reports for each conflict:
 * savepoint names and the kind of work, never anything a statement
 * carried.
 */
export type SavepointScopeConflictDetails =
    | {
        readonly conflict: typeof SavepointScopeConflict.OutsideOpenScope;
        readonly work: SavepointScopeWork;

        /** The innermost open scope's savepoint. */
        readonly openScope: string;
    }
    | {
        readonly conflict: typeof SavepointScopeConflict.ScopeEnded;
        readonly work: SavepointScopeWork;

        /** The savepoint of the scope the work came from. */
        readonly endedScope: string;
        readonly endedAs: "rolled back" | "abandoned";
    }
    | {
        readonly conflict: typeof SavepointScopeConflict.ChildScopeOpen;
        readonly reportedBy: "outer scope";

        /** The savepoint of the scope that finished. */
        readonly scope: string;

        /** The savepoint of the scope still open inside it. */
        readonly openScope: string;
    }
    | {
        readonly conflict: typeof SavepointScopeConflict.ChildScopeOpen;
        readonly reportedBy: "inner scope";

        /**
         * The savepoint of the scope that was still open, and was rolled
         * back with the scope around it.
         */
        readonly openScope: string;
    }
    | {
        readonly conflict: typeof SavepointScopeConflict.ScopeOpenAtCommit;

        /** The savepoint of the outermost scope still open. */
        readonly openScope: string;

        /**
         * True when the transaction rolled back; false when a manual
         * `commit()` was refused and the transaction is still open.
         */
        readonly settledAsRolledBack: boolean;
    };
