import type { RelationSet } from "@voltis/modules/Database/Orm/Relations/RelationSet";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationDeclarations } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationHandleType } from "@voltis/modules/Database/Orm/Types/RelationHandleType";
import type { LoadStepOf } from "@voltis/modules/Database/Orm/Types/RelationParts";

/**
 * What `relations()` returns: the set, with a handle for each relation
 * declared, by name.
 */
export type RelationsOf<OwnerTable extends AnyTable, Declarations extends RelationDeclarations> =
    & RelationSet
    & {
        readonly [Name in keyof Declarations & string]: RelationHandleType<
            OwnerTable["$alias"],
            readonly [LoadStepOf<Name, Declarations[Name]>],
            Declarations[Name]
        >;
    };
