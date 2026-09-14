import { LogicalCombination } from "@voltis/modules/Database/Query/Expressions/Internal/LogicalCombination";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** `and(a, b, …)` — n-ary and structural: parentheses follow the tree, and same-operator nesting flattens. */
export function and<Refs extends string>(...conditions: readonly BooleanExpression<Refs, boolean>[]): BooleanExpression<Refs>
{
    return LogicalCombination.combine(LogicalOperator.And, conditions, "and");
}
