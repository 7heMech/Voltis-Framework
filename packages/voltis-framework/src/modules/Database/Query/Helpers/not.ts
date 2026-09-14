import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** `not(condition)`. */
export function not<Refs extends string>(condition: BooleanExpression<Refs, boolean>): BooleanExpression<Refs>
{
    return condition.not();
}
