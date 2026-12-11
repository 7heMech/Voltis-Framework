import { LensCast } from "#voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { WindowCall } from "#voltis/modules/Database/Query/Expressions/Internal/WindowCall";
import { WindowFunctionName } from "#voltis/modules/Database/Query/Ast/WindowFunctionName";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { WindowOf } from "#voltis/modules/Database/Query/Expressions/Types/AggregateLens";

/** `lead(expression, offset)` — the argument's own type (null past the partition's edge) and family surface; needs `.over(...)`. */
export function lead<Argument extends Expression<unknown, string, boolean>>(
    expression: Argument, offset: number = 1
): WindowOf<Argument["$family"], Argument["$type"] | null, Argument["$refs"], false, "lead">
{
    if (Number.isSafeInteger(offset) === false || offset < 0)
    {
        throw new QueryBuildError(`lead() needs a non-negative integer offset — received ${String(offset)}`);
    }

    return LensCast.narrow(WindowCall.build(
        WindowFunctionName.Lead,
        [expression.node, { kind: "bind", value: offset, castTo: null }],
        expression,
        { family: expression.family, decode: expression.decode, isNeverNull: false },
        "lead"
    ));
}
