import type { RelationCardinality } from "#voltis/modules/Database/Orm/Types/RelationCardinality";

/**
 * One step of a relation handle's path, as the type of what loading it
 * adds: the relation's name, the row each related object is, and what
 * the relation holds — one row, one or none, or a list.
 */
export type LoadStep<Name extends string, RowType, Cardinality extends RelationCardinality> = {
    readonly name: Name;
    readonly row: RowType;
    readonly cardinality: Cardinality;
};

/** Any step of any handle's path. */
export type AnyLoadStep = LoadStep<string, object, RelationCardinality>;
