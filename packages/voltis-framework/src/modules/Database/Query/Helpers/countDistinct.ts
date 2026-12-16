import { AggregateCall } from "#voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "#voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { AggregateExpression } from "#voltis/modules/Database/Query/Expressions/AggregateExpression";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";

/** `count(distinct expression)` — `number` through the guarded decode, never null, landing under `countDistinct`. */
export function countDistinct<Refs extends string>(
    expression: Expression<unknown, Refs, boolean>
): AggregateExpression<number, Refs, true, "countDistinct">
{
    return AggregateCall.build<number, Refs, true, "countDistinct">(
        AggregateName.Count,
        expression,
        { family: ColumnFamily.Numeric, decode: DeclaredDecode.Number, isNeverNull: true },
        "countDistinct"
    ).distinct();
}
