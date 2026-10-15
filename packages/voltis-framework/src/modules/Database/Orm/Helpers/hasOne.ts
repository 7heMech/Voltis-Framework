import { Relation } from "@voltis/modules/Database/Orm/Relations/Relation";
import { RelationArguments } from "@voltis/modules/Database/Orm/Relations/RelationArguments";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationColumn } from "@voltis/modules/Database/Orm/Types/RelationColumn";
import type { RelationDeclarations, RelationDeclarationsFrom } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationNameRules } from "@voltis/modules/Database/Orm/Types/RelationNameRules";

/**
 * Declares a relation through a foreign key on the related table to the
 * owner, inside `relations()`: loads the one related row, or `null`,
 * leaving out retired rows on a table with the `softDeletes` option. A
 * row with several related rows is refused when it loads. The foreign
 * key is found from the schema; `via` names it when the related table
 * has several to the owner. `nested` declares the related table's own
 * relations, loaded through this one.
 *
 * ```ts
 * pinnedComment: hasOne(comments, comments.pinnedOnPostId),
 * ```
 */
export function hasOne<TargetTable extends AnyTable, Nested extends RelationDeclarationsFrom<TargetTable["$alias"]> = {}>(
    target: TargetTable,
    nested?: Nested & RelationNameRules<TargetTable>
): Relation<TargetTable, "one-or-null", Nested, string>;
export function hasOne<
    TargetTable extends AnyTable,
    Via extends RelationColumn & { readonly $table: TargetTable["$alias"] },
    Nested extends RelationDeclarationsFrom<TargetTable["$alias"]> = {}
>(
    target: TargetTable,
    via: Via,
    nested?: Nested & RelationNameRules<TargetTable>
): Relation<TargetTable, "one-or-null", Nested, string>;
export function hasOne(
    target: AnyTable,
    viaOrNested?: RelationColumn | RelationDeclarations,
    nested?: RelationDeclarations
): Relation<AnyTable, "one-or-null", RelationDeclarations, string>
{
    const relationArguments = RelationArguments.read(viaOrNested, nested);

    return Relation.hasOne(target, relationArguments.via, relationArguments.nested);
}
