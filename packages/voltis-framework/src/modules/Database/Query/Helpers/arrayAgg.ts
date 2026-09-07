import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import type { AggregateOf } from "@voltis/modules/Database/Query/Expressions/Types/AggregateLens";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** `array_agg(expression)` — an array of the argument's type, nullable (no rows → NULL), landing under `arrayAgg`. */
export function arrayAgg<Argument extends Expression<unknown, string, boolean>>(
    expression: Argument
): AggregateOf<"array", readonly Argument["$type"][] | null, Argument["$refs"], false, "arrayAgg">
{
    return LensCast.narrow(AggregateCall.build(
        AggregateName.ArrayAgg,
        expression,
        { family: ColumnFamily.Array, decode: DeclaredDecode.None, isNeverNull: false },
        "arrayAgg"
    ));
}
