import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { SqlTypeNodeFactory } from "@voltis/modules/Database/Query/Expressions/Internal/SqlTypeNodeFactory";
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
 *
 * A temporal key's boundary cell is the server's own text (see
 * `KeysetProjection`), so it binds back under the key's SQL type —
 * `$n::timestamptz` — and the comparison is exact to the microsecond.
 * The key itself stays bare on the left, so an index on it still serves.
 */
export class KeysetPredicate
{
    /**
     * Rows after the boundary in the ordering's own directions — or
     * before it, when `reversed`; `inclusive` admits the boundary row
     * itself, the form an empty page's cursor back is minted with so
     * the caller returns to the row it arrived past.
     */
    public static beyond(
        orderBy: readonly OrderItemNode[],
        cells: readonly DatabaseValue[],
        reversed: boolean,
        inclusive: boolean = false
    ): ExpressionNode
    {
        const directions = orderBy.map((item) => reversed ? KeysetPredicate.flip(item.direction) : item.direction);
        const isUniform = directions.every((direction) => direction === directions[0]);

        if (isUniform)
        {
            const isAscending = directions[0] === SortDirection.Ascending;
            const operator = inclusive
                ? (isAscending ? BinaryOperator.GreaterThanOrEqual : BinaryOperator.LessThanOrEqual)
                : (isAscending ? BinaryOperator.GreaterThan : BinaryOperator.LessThan);

            return KeysetPredicate.rowComparison(operator, orderBy, cells);
        }

        const alternatives = orderBy.map((item, index): ExpressionNode =>
        {
            const strict: ExpressionNode = {
                kind: "binary",
                operator: directions[index] === SortDirection.Ascending ? BinaryOperator.GreaterThan : BinaryOperator.LessThan,
                left: item.expression,
                right: KeysetPredicate.bind(cells[index], item),
            };
            const equalPrefix = orderBy.slice(0, index).map((earlier, earlierIndex): ExpressionNode => ({
                kind: "binary",
                operator: BinaryOperator.Equal,
                left: earlier.expression,
                right: KeysetPredicate.bind(cells[earlierIndex], earlier),
            }));

            return equalPrefix.length === 0
                ? strict
                : { kind: "logical", operator: LogicalOperator.And, operands: [...equalPrefix, strict] };
        });

        // Inclusive over a mixed ordering: the boundary row itself is
        // the one further alternative — every key equal.
        const boundaryItself: ExpressionNode[] = inclusive
            ? [{
                kind: "logical",
                operator: LogicalOperator.And,
                operands: orderBy.map((item, index): ExpressionNode => ({
                    kind: "binary",
                    operator: BinaryOperator.Equal,
                    left: item.expression,
                    right: KeysetPredicate.bind(cells[index], item),
                })),
            }]
            : [];
        const allAlternatives = [...alternatives, ...boundaryItself];

        return allAlternatives.length === 1
            ? allAlternatives[0]
            : { kind: "logical", operator: LogicalOperator.Or, operands: allAlternatives };
    }

    /** `keys <= boundary`, the fixed-boundary cap of a chunk walk over an ascending key tuple. */
    public static atOrBefore(keys: readonly OrderItemNode[], cells: readonly DatabaseValue[]): ExpressionNode
    {
        return KeysetPredicate.rowComparison(BinaryOperator.LessThanOrEqual, keys, cells);
    }

    private static rowComparison(operator: BinaryOperator, items: readonly OrderItemNode[], cells: readonly DatabaseValue[]): ExpressionNode
    {
        if (items.length === 1)
        {
            return { kind: "binary", operator, left: items[0].expression, right: KeysetPredicate.bind(cells[0], items[0]) };
        }

        return {
            kind: "binary",
            operator,
            left: { kind: "row", items: items.map((item) => item.expression) },
            right: { kind: "row", items: cells.map((cell, index) => KeysetPredicate.bind(cell, items[index])) },
        };
    }

    /** A boundary cell as a bind: a temporal key's text under the key's own SQL type, every other cell as it is. */
    private static bind(value: DatabaseValue, item: OrderItemNode): BindNode
    {
        return {
            kind: "bind",
            value,
            castTo: item.temporalKind === null ? null : SqlTypeNodeFactory.forTemporalKind(item.temporalKind),
        };
    }

    private static flip(direction: SortDirection): SortDirection
    {
        return direction === SortDirection.Ascending ? SortDirection.Descending : SortDirection.Ascending;
    }
}
