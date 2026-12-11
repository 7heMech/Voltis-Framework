import type { RelationNode } from "#voltis/modules/Database/Orm/Relations/RelationNode";
import type { RelationNarrowing } from "#voltis/modules/Database/Orm/Types/RelationNarrowing";

/**
 * One step of a relation handle's path from the repository's table: the
 * relation it loads; the narrowing `where()` gave it, or `null` when
 * every related row loads; and whether `withTrashed()` asked for the
 * related table's retired rows too, which are otherwise left out.
 */
export type HandleStep = {
    readonly node: RelationNode;
    readonly narrowing: RelationNarrowing | null;
    readonly includesRetiredRows: boolean;
};
