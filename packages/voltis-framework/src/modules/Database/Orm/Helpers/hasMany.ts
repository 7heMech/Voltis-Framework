import { Relation } from "@voltis/modules/Database/Orm/Relations/Relation";
import { RelationArguments } from "@voltis/modules/Database/Orm/Relations/RelationArguments";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationColumn } from "@voltis/modules/Database/Orm/Types/RelationColumn";
import type { RelationDeclarations, RelationDeclarationsFrom } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationNameRules } from "@voltis/modules/Database/Orm/Types/RelationNameRules";

/**
 * Declares a relation through a foreign key on the related table to the
 * owner, inside `relations()`: loads every related row, ordered by the
 * related table's primary key, leaving out retired rows on a table with
 * the `softDeletes` option. The foreign key is found from the schema;
 * `via` names it when the related table has several to the owner.
 * `nested` declares the related table's own relations, loaded through
 * this one.
 *
 * ```ts
 * comments: hasMany(comments, {
 *     author: belongsTo(users, comments.authorId),
 * }),
 * ```
 */
export function hasMany<TargetTable extends AnyTable, Nested extends RelationDeclarationsFrom<TargetTable["$alias"]> = {}>(
    target: TargetTable,
    nested?: Nested & RelationNameRules<TargetTable>
): Relation<TargetTable, "many", Nested, string>;
export function hasMany<
    TargetTable extends AnyTable,
    Via extends RelationColumn & { readonly $table: TargetTable["$alias"] },
    Nested extends RelationDeclarationsFrom<TargetTable["$alias"]> = {}
>(
    target: TargetTable,
    via: Via,
    nested?: Nested & RelationNameRules<TargetTable>
): Relation<TargetTable, "many", Nested, string>;
export function hasMany(
    target: AnyTable,
    viaOrNested?: RelationColumn | RelationDeclarations,
    nested?: RelationDeclarations
): Relation<AnyTable, "many", RelationDeclarations, string>
{
    const relationArguments = RelationArguments.read(viaOrNested, nested);

    return Relation.hasMany(target, relationArguments.via, relationArguments.nested);
}
