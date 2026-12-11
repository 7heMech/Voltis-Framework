import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";

/**
 * The conditions `where()` put on one relation of a handle, each over
 * the related table, combined with AND. Compared by identity: handles
 * agree on a relation's narrowing only when they share this object,
 * which a narrowed handle's nested handles do.
 */
export type RelationNarrowing = {
    readonly conditions: readonly Expression<boolean | null, string, boolean>[];
};
