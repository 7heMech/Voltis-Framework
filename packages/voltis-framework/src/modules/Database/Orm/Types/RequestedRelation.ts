import type { RelationNode } from "#voltis/modules/Database/Orm/Relations/RelationNode";
import type { RelationNarrowing } from "#voltis/modules/Database/Orm/Types/RelationNarrowing";

/**
 * One relation a load asks for, once every handle it was given is
 * merged: the relation, its one narrowing or `null`, whether it loads
 * the related table's retired rows too, and the relations asked for
 * under it, in the order they were first named.
 */
export type RequestedRelation = {
    readonly node: RelationNode;
    readonly narrowing: RelationNarrowing | null;
    readonly includesRetiredRows: boolean;
    readonly nested: readonly RequestedRelation[];
};
