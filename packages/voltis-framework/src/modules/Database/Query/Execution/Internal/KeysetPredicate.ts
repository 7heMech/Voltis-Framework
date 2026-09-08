import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import type { BindNode, ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { OrderItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";

/**
 * The keyset comparison a walk appends to its `where`: the rows
 * strictly beyond a boundary row in the walk's order. A uniform
 * ordering uses row comparison — `(a, b) > ($1, $2)` — which Postgres
 * evaluates lexicographically; a mixed ordering expands to the
 * equivalent `(a > $1) or (a = $1 and b < $2) or …`, since row
 * comparison cannot express a direction per column.
 */
export class KeysetPredicate
{
    /** Rows after the boundary in the ordering's own directions — or before it, when `reversed`. */
    public static beyond(orderBy: readonly OrderItemNode[], cells: readonly DatabaseValue[], reversed: boolean): ExpressionNode
    {
        const directions = orderBy.map((item) => reversed ? KeysetPredicate.flip(item.direction) : item.direction);
        const isUniform = directions.every((direction) => direction === directions[0]);

        if (isUniform)
        {
            return KeysetPredicate.rowComparison(
                directions[0] === SortDirection.Ascending ? BinaryOperator.GreaterThan : BinaryOperator.LessThan,
                orderBy.map((item) => item.expression),
                cells
            );
        }

        const alternatives = orderBy.map((item, index): ExpressionNode =>
        {
            const strict: ExpressionNode = {
                kind: "binary",
                operator: directions[index] === SortDirection.Ascending ? BinaryOperator.GreaterThan : BinaryOperator.LessThan,
                left: item.expression,
                right: KeysetPredicate.bind(cells[index]),
            };
            const equalPrefix = orderBy.slice(0, index).map((earlier, earlierIndex): ExpressionNode => ({
                kind: "binary",
                operator: BinaryOperator.Equal,
                left: earlier.expression,
                right: KeysetPredicate.bind(cells[earlierIndex]),
            }));

            return equalPrefix.length === 0
                ? strict
                : { kind: "logical", operator: LogicalOperator.And, operands: [...equalPrefix, strict] };
        });

        return alternatives.length === 1
            ? alternatives[0]
            : { kind: "logical", operator: LogicalOperator.Or, operands: alternatives };
    }

    /** `keys <= boundary`, the fixed-boundary cap of a chunk walk over an ascending key tuple. */
    public static atOrBefore(keys: readonly ExpressionNode[], cells: readonly DatabaseValue[]): ExpressionNode
    {
        return KeysetPredicate.rowComparison(BinaryOperator.LessThanOrEqual, keys, cells);
    }

    private static rowComparison(operator: BinaryOperator, expressions: readonly ExpressionNode[], cells: readonly DatabaseValue[]): ExpressionNode
    {
        if (expressions.length === 1)
        {
            return { kind: "binary", operator, left: expressions[0], right: KeysetPredicate.bind(cells[0]) };
        }

        return {
            kind: "binary",
            operator,
            left: { kind: "row", items: expressions },
            right: { kind: "row", items: cells.map((cell) => KeysetPredicate.bind(cell)) },
        };
    }

    private static bind(value: DatabaseValue): BindNode
    {
        return { kind: "bind", value, castTo: null };
    }

    private static flip(direction: SortDirection): SortDirection
    {
        return direction === SortDirection.Ascending ? SortDirection.Descending : SortDirection.Ascending;
    }
}
