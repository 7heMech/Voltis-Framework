import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How a relation declaration says its rows are found, by kind: the
 * owner's own foreign-key column for `belongsTo()`; the related table's
 * foreign key to the owner for `hasOne()` / `hasMany()`, named, or left
 * for the relation to find from the schema; or the pivot table between
 * the two for `belongsToMany()`.
 */
export type DeclaredRelationKeys =
    | { readonly kind: "belongs-to"; readonly via: ReferencedColumn }
    | { readonly kind: "has-one" | "has-many"; readonly via: ReferencedColumn | null }
    | { readonly kind: "belongs-to-many"; readonly pivot: AnyTable };
