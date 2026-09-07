import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { AggregateExpression } from "@voltis/modules/Database/Query/Expressions/AggregateExpression";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * `count(*)`, or `count(expression)` — `number` through the guarded
 * decode (Postgres counts in int8), never null, landing under `count`.
 */
export function count<Refs extends string = never>(
    expression?: Expression<unknown, Refs, boolean>
): AggregateExpression<number, Refs, true, "count">
{
    return AggregateCall.build<number, Refs, true, "count">(
        AggregateName.Count,
        expression ?? null,
        { family: ColumnFamily.Numeric, decode: DeclaredDecode.Number, isNeverNull: true },
        "count"
    );
}
