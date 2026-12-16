import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";

/** A check constraint as the table recorded it: its explicit name and the condition's node. */
export type ResolvedCheckConstraint = {
    readonly name: string;
    readonly condition: ExpressionNode;
};
