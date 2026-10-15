import { Relation } from "@voltis/modules/Database/Orm/Relations/Relation";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationDeclarationsFrom } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationNameRules } from "@voltis/modules/Database/Orm/Types/RelationNameRules";

/**
 * Declares a relation through a pivot table, inside `relations()`: the
 * pivot has one foreign key to the owner and one to the related table,
 * both found from the schema. Loads every related row the pivot links,
 * each once, ordered by the related table's primary key, leaving out
 * retired rows — of the pivot or the related table — on a table with
 * the `softDeletes` option. `nested` declares the related table's own
 * relations, loaded through this one.
 *
 * ```ts
 * tags: belongsToMany(tags, postTags),
 * ```
 */
export function belongsToMany<TargetTable extends AnyTable, Nested extends RelationDeclarationsFrom<TargetTable["$alias"]> = {}>(
    target: TargetTable,
    pivot: AnyTable,
    nested?: Nested & RelationNameRules<TargetTable>
): Relation<TargetTable, "many", Nested, string>
{
    return Relation.belongsToMany<TargetTable, Nested>(target, pivot, nested ?? {});
}
