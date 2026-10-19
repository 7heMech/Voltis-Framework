import type { OwnedChildren } from "@voltis/modules/Database/Orm/Types/OwnedChildren";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";

/**
 * What the unit of work knows about one object it tracks: the request
 * scope's state that owns it, where it is written, its key as loaded,
 * and its write shape as loaded — the snapshot a commit diffs against.
 * Records are replaced, never changed in place.
 */
export type PersistenceRecord = {
    readonly owner: UnitOfWorkState;
    readonly binding: PersistenceBinding;

    /**
     * The primary key as loaded: the stored row the object stands for,
     * whatever its key fields hold now.
     */
    readonly key: RecordedKey;

    /**
     * The object's write shape when it was loaded, or after its last
     * commit, copied so that nothing in it changes with the object.
     */
    readonly snapshot: WriteShape;

    /**
     * The parts the object owned when it was loaded, or after its last
     * commit, by part name: what a commit's membership diff compares the
     * parts it holds now with. Empty for an object that owns no parts.
     */
    readonly ownedChildren: OwnedChildren;

    /**
     * Whether the object's row is retired: read from its soft-delete
     * column when it was loaded or inserted, and moved by the commits
     * that retire or restore it. Always `false` on a table without the
     * `softDeletes` option.
     */
    readonly isRetired: boolean;
};
