import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * What the plain-column positions of the constraint helpers take: a
 * table's own column reference — an expression that carries a column
 * identity.
 */
export type ConstraintColumnReference = Expression<unknown, string, boolean> & {
    readonly $table: string;
    readonly $column: string;
};
