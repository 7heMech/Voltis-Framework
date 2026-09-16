import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { NullPlacement } from "@voltis/modules/Database/Query/Ast/NullPlacement";
import type { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";

/**
 * One item of a resolved index: the indexed expression, with a direction
 * and null placement only when the declaration gave them.
 */
export type IndexItemNode = {
    readonly expression: ExpressionNode;
    readonly direction: SortDirection | null;
    readonly nulls: NullPlacement | null;
};
