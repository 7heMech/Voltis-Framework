import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";

/**
 * One write a commit plans for one staged object. Its values are copies
 * taken when the commit was planned, so an edit made to the object while
 * the commit runs cannot change them. The query builder judges each
 * value when the statement is built.
 */
export type PlannedWrite =
    | {
        readonly operation: "insert";
        readonly stagedObject: object;
        readonly binding: PersistenceBinding;

        /** Every column the object holds. */
        readonly values: WriteShape;

        /**
         * Whether the object holds its whole key, so the row the INSERT
         * returns can be matched to it by key; `false` when the database
         * fills the key.
         */
        readonly holdsKey: boolean;
    }
    | {
        readonly operation: "update";
        readonly stagedObject: object;
        readonly binding: PersistenceBinding;

        /**
         * The object's record: its key as loaded, never the object's own,
         * selects the row.
         */
        readonly record: PersistenceRecord;

        /** The columns that changed since the snapshot, with their new values. */
        readonly changedValues: WriteShape;

        /**
         * The object's whole write shape: the snapshot to record once the
         * UPDATE stands.
         */
        readonly writeShape: WriteShape;
    }
    | {
        readonly operation: "delete";
        readonly stagedObject: object;
        readonly binding: PersistenceBinding;

        /** The object's record: its key as loaded selects the row. */
        readonly record: PersistenceRecord;
    };
