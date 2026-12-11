import { LensCast } from "#voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { WindowCall } from "#voltis/modules/Database/Query/Expressions/Internal/WindowCall";
import { WindowFunctionName } from "#voltis/modules/Database/Query/Ast/WindowFunctionName";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { WindowOf } from "#voltis/modules/Database/Query/Expressions/Types/AggregateLens";

/** `lastValue(expression)` — the argument's own type and family surface; needs `.over(...)`. */
export function lastValue<Argument extends Expression<unknown, string, boolean>>(
    expression: Argument
): WindowOf<Argument["$family"], Argument["$type"], Argument["$refs"], false, "lastValue">
{
    return LensCast.narrow(WindowCall.build(
        WindowFunctionName.LastValue,
        [expression.node],
        expression,
        { family: expression.family, decode: expression.decode, isNeverNull: false },
        "lastValue"
    ));
}
