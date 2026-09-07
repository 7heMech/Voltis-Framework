import { MergeActionExpression } from "@voltis/modules/Database/Query/Expressions/MergeActionExpression";

/** `merge_action()` — which arm a `MERGE` took for the row; accepted by a MERGE's `returning()` only. */
export function mergeAction(): MergeActionExpression
{
    return new MergeActionExpression();
}
