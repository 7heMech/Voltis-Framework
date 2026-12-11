import type { ConstraintColumn } from "#voltis/modules/Database/Schema/Types/ConstraintColumn";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { IndexItemNode } from "#voltis/modules/Database/Schema/Types/IndexItemNode";
import type { IndexMethod } from "#voltis/modules/Database/Types/IndexMethod";

/**
 * An index as the table recorded it: plain nodes and names, nothing
 * bound to a column object or a table reference.
 */
export type ResolvedIndex = {
    readonly name: string;
    readonly items: readonly IndexItemNode[];
    readonly isUnique: boolean;
    readonly method: IndexMethod;
    readonly condition: ExpressionNode | null;
    readonly includedColumns: readonly ConstraintColumn[];
};
