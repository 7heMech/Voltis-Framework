import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import type { AggregateOf } from "@voltis/modules/Database/Query/Expressions/Types/AggregateLens";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** `max(expression)` — the argument's own type, nullable (no rows → NULL), with the argument family's surface, landing under `max`. */
export function max<Argument extends Expression<unknown, string, boolean>>(
    expression: Argument
): AggregateOf<Argument["$family"], Argument["$type"] | null, Argument["$refs"], false, "max">
{
    return LensCast.narrow(AggregateCall.build(
        AggregateName.Max,
        expression,
        { family: expression.family, decode: expression.decode, isNeverNull: false },
        "max"
    ));
}
