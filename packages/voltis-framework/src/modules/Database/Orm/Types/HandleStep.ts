import type { RelationNode } from "@voltis/modules/Database/Orm/Relations/RelationNode";
import type { RelationNarrowing } from "@voltis/modules/Database/Orm/Types/RelationNarrowing";

/**
 * One step of a relation handle's path from the repository's table: the
 * relation it loads, and the narrowing `where()` gave it, or `null`
 * when every related row loads.
 */
export type HandleStep = {
    readonly node: RelationNode;
    readonly narrowing: RelationNarrowing | null;
};
