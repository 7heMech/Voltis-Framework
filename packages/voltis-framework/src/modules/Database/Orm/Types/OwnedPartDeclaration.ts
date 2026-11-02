import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ColumnOf } from "@voltis/modules/Database/Orm/Types/ColumnOf";
import type { PartsOf } from "@voltis/modules/Database/Orm/Types/PartsOf";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * What `ownsMany()` / `ownsOne()` declare about a part:
 *
 * - `via`: the part table's foreign key to its owner's primary key,
 *   which the framework fills;
 * - `children`: the parts the owner holds now (an array for
 *   `ownsMany()`, one part or `null` for `ownsOne()`);
 * - `toDomain`: a part from its row and its own loaded parts;
 * - `toRow`: the part's write shape, without the `via` column;
 * - `parts`: the part's own parts, declared the same way.
 */
export type OwnedPartDeclaration<
    OwnerType extends object,
    PartTable extends AnyTable,
    PartType extends object,
    Via extends ColumnOf<PartTable>,
    NestedDeclarations,
    ChildrenType
> = {
    readonly via: Via;
    readonly children: (owner: OwnerType) => ChildrenType;
    readonly toDomain: (row: InferRow<PartTable>, parts: PartsOf<NestedDeclarations>) => PartType;
    readonly toRow: (part: PartType) => Omit<InferInsert<PartTable>, Via["$column"]>;
    readonly parts?: NestedDeclarations;
};
