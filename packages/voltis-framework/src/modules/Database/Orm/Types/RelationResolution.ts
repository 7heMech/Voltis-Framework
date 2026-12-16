import type { PrimaryKeyMatcher } from "#voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { ResolvedRelationKeys } from "#voltis/modules/Database/Orm/Types/ResolvedRelationKeys";

/**
 * What loading a relation needs, worked out once: the columns it
 * matches rows by, and how its related rows are keyed and tracked —
 * as the related table's rows, the binding every tier-1 path to that
 * table shares.
 */
export type RelationResolution = {
    readonly keys: ResolvedRelationKeys;
    readonly targetKeyMatcher: PrimaryKeyMatcher;
    readonly targetBinding: PersistenceBinding;
};
