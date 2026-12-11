import type { RelationCardinality } from "#voltis/modules/Database/Orm/Types/RelationCardinality";

/**
 * What loading one relation puts on a row, as a type: the related row,
 * what the relation holds, and the loads under it, by relation name.
 * Two handles that share a relation intersect here, so their nested
 * loads merge.
 */
export type RelationLoad<RowType, Cardinality extends RelationCardinality, NestedLoads> = {
    readonly row: RowType;
    readonly cardinality: Cardinality;
    readonly nested: NestedLoads;
};

/** Any relation's load. */
export type AnyRelationLoad = RelationLoad<object, RelationCardinality, object>;
