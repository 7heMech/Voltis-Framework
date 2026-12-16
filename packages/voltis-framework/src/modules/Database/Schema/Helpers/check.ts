import { CheckConstraintDefinition } from "#voltis/modules/Database/Schema/Constraints/CheckConstraintDefinition";
import type { BooleanExpression } from "#voltis/modules/Database/Query/Expressions/Expression";

/**
 * Declares a check constraint under an explicit name —
 * `check('users_age_positive', users.age.gt(0))`. Used inside the
 * `checks` callback of `table()`; a column's `oneOf()` remains the
 * column-level check. Recorded only, nothing creates it.
 */
export function check(name: string, condition: BooleanExpression<string, boolean, boolean | null>): CheckConstraintDefinition
{
    return CheckConstraintDefinition.named(name, condition);
}
