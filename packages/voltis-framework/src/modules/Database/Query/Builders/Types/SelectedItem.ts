import type { AnyExpression } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";

/**
 * One item of a select list as the builder records it: the output key
 * and the expression behind it — a column, an aliased expression's
 * expression, or a free function. `hidden` items ride the projection
 * for keyset ordering and never reach the row.
 */
export type SelectedItem = {
    readonly key: string;
    readonly expression: AnyExpression;
    readonly hidden: boolean;
};
