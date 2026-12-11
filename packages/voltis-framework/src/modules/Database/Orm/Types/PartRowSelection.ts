import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * Which owners' parts a selection covers: owners given by their key
 * values, or owners that are themselves the parts another selection
 * covers, read by their key column.
 */
type SelectedOwners =
    | { readonly kind: "key-values"; readonly keyValues: readonly DatabaseValue[] }
    | { readonly kind: "part-rows"; readonly ownerKeyPropertyName: string; readonly ownerSelection: PartRowSelection };

/**
 * Which rows of a part table a removal deletes: every row whose via
 * column holds one of the selected owners' keys, so rows added since
 * the owner was loaded go too.
 */
export type PartRowSelection = {
    readonly partTable: AnyTable;

    /** The part table's foreign key to its owner, by property name. */
    readonly viaPropertyName: string;

    readonly owners: SelectedOwners;
};
