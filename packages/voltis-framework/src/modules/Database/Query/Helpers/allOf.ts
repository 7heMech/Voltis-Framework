import { LogicalCombination } from "#voltis/modules/Database/Query/Expressions/Internal/LogicalCombination";
import { LogicalOperator } from "#voltis/modules/Database/Query/Ast/LogicalOperator";
import type { BooleanExpression } from "#voltis/modules/Database/Query/Expressions/Expression";

/** One predicate over a column list, all of which must hold. */
export function allOf<Column, Refs extends string>(
    columns: readonly Column[],
    predicate: (column: Column) => BooleanExpression<Refs, boolean>
): BooleanExpression<Refs>
{
    return LogicalCombination.combine(LogicalOperator.And, columns.map(predicate), "allOf");
}
