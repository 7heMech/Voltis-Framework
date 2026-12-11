import type { RelationHandle } from "#voltis/modules/Database/Orm/Relations/RelationHandle";
import type { AnyLoadStep } from "#voltis/modules/Database/Orm/Types/LoadStep";
import type { AnyRelation } from "#voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { LoadStepOf, NestedRelationsOf } from "#voltis/modules/Database/Orm/Types/RelationParts";

/**
 * A relation handle with its nested relations as properties: the value
 * `relations()` hands out for each relation, and `comments.author` for
 * one nested under another. `RootAlias` is the table the repository's
 * relations start from; `Steps` the path from there, as what loading it
 * adds.
 */
export type RelationHandleType<RootAlias extends string, Steps extends readonly AnyLoadStep[], Declaration extends AnyRelation> =
    & RelationHandle<RootAlias, Steps, Declaration>
    & {
        readonly [Name in keyof NestedRelationsOf<Declaration> & string]: RelationHandleType<
            RootAlias,
            readonly [...Steps, LoadStepOf<Name, NestedRelationsOf<Declaration>[Name]>],
            NestedRelationsOf<Declaration>[Name]
        >;
    };
