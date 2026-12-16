import { ExistsExpression } from "#voltis/modules/Database/Query/Expressions/ExistsExpression";
import type { SubqueryLike } from "#voltis/modules/Database/Query/Expressions/Types/SubqueryLike";

/** `exists (subquery)` — never null; a correlated subquery resolves its references in the outer query. */
export function exists<Free extends string>(subquery: SubqueryLike<Free>): ExistsExpression<Free>
{
    return new ExistsExpression(subquery, false);
}
