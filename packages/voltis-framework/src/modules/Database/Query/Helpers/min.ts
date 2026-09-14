import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import type { AggregateOf } from "@voltis/modules/Database/Query/Expressions/Types/AggregateLens";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** `min(expression)` — the argument's own type, nullable (no rows → NULL), with the argument family's surface, landing under `min`. */
export function min<Argument extends Expression<unknown, string, boolean>>(
    expression: Argument
): AggregateOf<Argument["$family"], Argument["$type"] | null, Argument["$refs"], false, "min">
{
    return LensCast.narrow(AggregateCall.build(
        AggregateName.Min,
        expression,
        { family: expression.family, decode: expression.decode, isNeverNull: false },
        "min"
    ));
}
