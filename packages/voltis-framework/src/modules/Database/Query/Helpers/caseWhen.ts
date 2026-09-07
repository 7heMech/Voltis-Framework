import { CaseExpression } from "@voltis/modules/Database/Query/Expressions/CaseExpression";
import type { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** `caseWhen(condition, value).when(…).else(value)` — typed by its branches; without `else` the result carries `| null`. */
export function caseWhen<Value, Refs extends string>(
    condition: BooleanExpression<Refs, boolean>,
    value: Value | Expression<Value, Refs, boolean>
): CaseExpression<Value, Refs>
{
    return CaseExpression.start(condition, value);
}
