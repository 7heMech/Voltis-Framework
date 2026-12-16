import { CaseExpression } from "#voltis/modules/Database/Query/Expressions/CaseExpression";
import type { BooleanExpression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { BranchFamily, BranchRefs, BranchType } from "#voltis/modules/Database/Query/Expressions/Types/CaseBranch";

/** `caseWhen(condition, value).when(…).else(value)` — typed by its branches, its family settled by the first expression branch; without `else` the result carries `| null`. */
export function caseWhen<Branch, Refs extends string>(
    condition: BooleanExpression<Refs, boolean>,
    value: Branch
): CaseExpression<BranchType<Branch>, Refs | BranchRefs<Branch>, BranchFamily<Branch>>
{
    return CaseExpression.start(condition, value);
}
