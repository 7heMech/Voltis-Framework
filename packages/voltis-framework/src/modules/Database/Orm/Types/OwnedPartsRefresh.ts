import type { OwnedChildren } from "#voltis/modules/Database/Orm/Types/OwnedChildren";
import type { TrackedObjectEntry } from "#voltis/modules/Database/Orm/Types/TrackedObjectEntry";

/**
 * An owner whose parts a commit changes, with the parts it owns once the
 * commit stands: when the commit is applied, its record's list of owned
 * parts is refreshed to these.
 */
export type OwnedPartsRefresh = {
    readonly entry: TrackedObjectEntry;
    readonly ownedChildren: OwnedChildren;
};
