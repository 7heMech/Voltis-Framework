import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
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
         * The whole key the object held when it was planned, which the
         * row its INSERT returns is matched by; `null` when the database
         * fills the key, so the INSERT goes alone and returns one row.
         */
        readonly heldKey: RecordedKey | null;
    }
    | {
        readonly operation: "update";
        readonly stagedObject: object;
        readonly binding: PersistenceBinding;

        /**
         * The object's tracked entry. Its record's key as loaded, never
         * the object's own, selects the row, and its snapshot is replaced
         * once the UPDATE stands.
         */
        readonly entry: TrackedObjectEntry;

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

        /**
         * The object's tracked entry: its record's key as loaded selects
         * the row, and the entry leaves the unit of work once the DELETE
         * stands.
         */
        readonly entry: TrackedObjectEntry;
    };
