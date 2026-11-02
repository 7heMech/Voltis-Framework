import type { RelationHandle } from "@voltis/modules/Database/Orm/Relations/RelationHandle";
import type { AnyLoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";
import type { AnyRelation } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";

/** Any relation handle, whichever table it starts from. */
export type AnyRelationHandle = RelationHandle<string, readonly AnyLoadStep[], AnyRelation>;
