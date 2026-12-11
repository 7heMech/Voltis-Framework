import { OwnedPart } from "#voltis/modules/Database/Orm/Parts/OwnedPart";
import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { ColumnOf } from "#voltis/modules/Database/Orm/Types/ColumnOf";
import type { OwnedPartDeclaration } from "#voltis/modules/Database/Orm/Types/OwnedPartDeclaration";
import type { OnePartOrNull } from "#voltis/modules/Database/Orm/Types/OnePartOrNull";
import type { PartDeclarationsOf } from "#voltis/modules/Database/Orm/Types/PartDeclarations";

/**
 * Declares a part the owner holds one of, or none (`null`), inside
 * `parts()` or a part's own `parts`. `via` is the part table's foreign
 * key to the owner's primary key, which the framework fills, so `toRow`
 * leaves it out.
 */
export function ownsOne<
    PartTable extends AnyTable,
    OwnerType extends object,
    PartType extends object,
    Via extends ColumnOf<PartTable>,
    NestedDeclarations extends PartDeclarationsOf<PartType> = {}
>(
    table: PartTable,
    declaration: OwnedPartDeclaration<OwnerType, PartTable, PartType, Via, NestedDeclarations, OnePartOrNull<PartType>>
): OwnedPart<OwnerType, PartTable, PartType, "one">
{
    return OwnedPart.one(table, declaration);
}
