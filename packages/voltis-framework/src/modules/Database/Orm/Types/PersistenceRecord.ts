import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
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

    /** The primary key as loaded, normalised the way the identity map keys it. */
    readonly normalisedKey: string;

    readonly snapshot: WriteShape;
};
