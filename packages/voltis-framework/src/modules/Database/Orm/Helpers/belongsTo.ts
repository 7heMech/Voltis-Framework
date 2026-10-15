import { Relation } from "@voltis/modules/Database/Orm/Relations/Relation";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationColumn } from "@voltis/modules/Database/Orm/Types/RelationColumn";
import type { RelationDeclarationsFrom } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationNameRules } from "@voltis/modules/Database/Orm/Types/RelationNameRules";

/**
 * Declares a relation through a foreign key on the owner's own table,
 * inside `relations()`: `via` is the owner's column, and the column its
 * foreign key references is the related row's key. Loads one related
 * row, or `null` when `via` is nullable — retired or not, on a related
 * table with the `softDeletes` option, since the key holds that row.
 * `nested` declares the related table's own relations, loaded through
 * this one.
 *
 * ```ts
 * author: belongsTo(users, posts.authorId),
 * ```
 */
export function belongsTo<
    TargetTable extends AnyTable,
    Via extends RelationColumn,
    Nested extends RelationDeclarationsFrom<TargetTable["$alias"]> = {}
>(
    target: TargetTable,
    via: Via,
    nested?: Nested & RelationNameRules<TargetTable>
): Relation<TargetTable, Via["$state"]["nullable"] extends true ? "one-or-null" : "one", Nested, Via["$table"]>
{
    return Relation.belongsTo<TargetTable, Via, Nested>(target, via, nested ?? {});
}
