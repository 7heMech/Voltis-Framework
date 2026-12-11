import type { OwnedChildren } from "#voltis/modules/Database/Orm/Types/OwnedChildren";
import type { ParentLink } from "#voltis/modules/Database/Orm/Types/ParentLink";
import type { PartRowSelection } from "#voltis/modules/Database/Orm/Types/PartRowSelection";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { RecordedKey } from "#voltis/modules/Database/Orm/Types/RecordedKey";
import type { TrackedObjectEntry } from "#voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { UpdateVersioning } from "#voltis/modules/Database/Orm/Types/UpdateVersioning";
import type { WriteShape } from "#voltis/modules/Database/Orm/Types/WriteShape";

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

        /**
         * What the INSERT sends: the object's write shape, and for a part
         * its owner's key in the via column, when it is known now.
         */
        readonly values: WriteShape;

        /** The object's write shape when planned: what its snapshot starts from. */
        readonly writeShape: WriteShape;

        /**
         * The whole key the object held when it was planned, which the
         * row its INSERT returns is matched by; `null` when the database
         * fills the key, so the INSERT goes alone and returns one row.
         */
        readonly heldKey: RecordedKey | null;

        /**
         * For a part whose owner is inserted in this commit with a key the
         * database generates, where its via cell comes from once the
         * owner's INSERT returns; `null` when `values` already holds it, or
         * the object is no part.
         */
        readonly parentLink: ParentLink | null;

        /** The parts the object owns as planned, which its record takes. */
        readonly ownedChildren: OwnedChildren;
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
         * The values the commit writes itself beside the changed columns:
         * the stamped update time, and the soft-delete column of a row it
         * retires or restores. Empty when it writes none.
         */
        readonly managedValues: WriteShape;

        /** How the UPDATE moves the version column, or `null` when it has none. */
        readonly versioning: UpdateVersioning | null;

        /**
         * The write shape the object's snapshot is built from once the
         * UPDATE stands: its write shape when planned — or, for a
         * retirement, which writes none of the object's own changes, its
         * snapshot as loaded.
         */
        readonly writeShape: WriteShape;

        /**
         * Whether the UPDATE retires the row. A retirement retires only a
         * row still live, so a row another request retired since the load
         * keeps the time it was retired at; and a row retired or deleted
         * since is no failure: the commit holds the object as retired and
         * applies nothing to it.
         */
        readonly isRetirement: boolean;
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
    }
    | {
        readonly operation: "delete-parts";

        /** The object whose removal takes these parts with it. */
        readonly stagedObject: object;

        /** The part table's binding. */
        readonly binding: PersistenceBinding;

        readonly selection: PartRowSelection;

        /**
         * The tracked parts the removed owners' records hold, which leave
         * the unit of work once the DELETE stands. A row the DELETE takes
         * that no owner's record holds — one added since the owner was
         * loaded — is not among them, so an object held for it stays
         * tracked.
         */
        readonly removedEntries: readonly TrackedObjectEntry[];
    };
