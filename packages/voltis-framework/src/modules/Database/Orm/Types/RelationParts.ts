import type { Relation } from "@voltis/modules/Database/Orm/Relations/Relation";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { LoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
import type { RelationCardinality } from "@voltis/modules/Database/Orm/Types/RelationCardinality";
import type { RelationDeclarations } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";

/** The table a relation declaration targets. */
export type RelationTargetOf<Declaration> = Declaration extends Relation<infer TargetTable, RelationCardinality, RelationDeclarations, never>
    ? TargetTable
    : never;

/** The relations a declaration nests under itself. */
export type NestedRelationsOf<Declaration> = Declaration extends Relation<AnyTable, RelationCardinality, infer Nested, never>
    ? Nested
    : never;

/**
 * The step a declaration adds to a handle's path under the name it is
 * declared with: the target table's row, and what the relation holds.
 */
export type LoadStepOf<Name extends string, Declaration> = Declaration extends Relation<
    infer TargetTable,
    infer Cardinality,
    RelationDeclarations,
    never
>
    ? LoadStep<Name, MutableRow<TargetTable>, Cardinality>
    : never;
