import { LogicalCombination } from "@voltis/modules/Database/Query/Expressions/Internal/LogicalCombination";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** One predicate over a column list, none of which may hold. */
export function noneOf<Column, Refs extends string>(
    columns: readonly Column[],
    predicate: (column: Column) => BooleanExpression<Refs, boolean>
): BooleanExpression<Refs>
{
    return LogicalCombination.combine(LogicalOperator.Or, columns.map(predicate), "noneOf").not();
}
