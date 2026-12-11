import { ExistsExpression } from "#voltis/modules/Database/Query/Expressions/ExistsExpression";
import type { SubqueryLike } from "#voltis/modules/Database/Query/Expressions/Types/SubqueryLike";

/** `not exists (subquery)` — the negation terminal beside `exists`. */
export function notExists<Free extends string>(subquery: SubqueryLike<Free>): ExistsExpression<Free>
{
    return new ExistsExpression(subquery, true);
}
