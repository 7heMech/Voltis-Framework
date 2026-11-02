import type { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { PartDeclarations } from "@voltis/modules/Database/Orm/Types/PartDeclarations";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";

/**
 * One declared part, checked and bound for the repository that owns it:
 * its declaration, the binding its objects are tracked and written
 * under, and the key facts loading and writing it need.
 */
export type OwnedPartBinding = {
    /** The part's name in its owner's declarations: `lines`. */
    readonly name: string;
    readonly part: PartDeclarations[string];
    readonly binding: PersistenceBinding;

    /** The part table's foreign key to its owner, by property name. */
    readonly viaPropertyName: string;

    /** The owner's one-column primary key the via column references, by property name. */
    readonly ownerKeyPropertyName: string;

    /** The part table's primary key: reads loaded rows' keys and orders them. */
    readonly keyMatcher: PrimaryKeyMatcher;
};
