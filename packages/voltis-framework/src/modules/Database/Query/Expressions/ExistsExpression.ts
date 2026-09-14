import { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { SubqueryLike } from "@voltis/modules/Database/Query/Expressions/Types/SubqueryLike";

/** `exists (…)` / `not exists (…)` — never null; its references are the subquery's free aliases. */
export class ExistsExpression<Refs extends string> extends BooleanExpression<Refs, true>
{
    public constructor(subquery: SubqueryLike<Refs>, negated: boolean)
    {
        super(
            { kind: "exists", statement: subquery.toSelectNode(), negated },
            subquery.freeAliases,
            { isNeverNull: true }
        );
    }
}
