import type { Relation } from "#voltis/modules/Database/Orm/Relations/Relation";
import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationCardinality } from "#voltis/modules/Database/Orm/Types/RelationCardinality";

/**
 * Any relation declaration, whatever it targets and whichever table it
 * hangs from.
 */
export type AnyRelation = Relation<AnyTable, RelationCardinality, RelationDeclarations, never>;

/** The relations something declares, by name: `{ author: belongsTo(...) }`. */
export type RelationDeclarations = { readonly [relationName: string]: AnyRelation };

/**
 * Relation declarations that can hang from the table aliased
 * `OwnerAlias`: a `belongsTo()` only over one of that table's own
 * columns.
 */
export type RelationDeclarationsFrom<OwnerAlias extends string> = {
    readonly [relationName: string]: Relation<AnyTable, RelationCardinality, RelationDeclarations, OwnerAlias>;
};
