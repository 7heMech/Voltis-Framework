import { UniqueConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/UniqueConstraintDefinition";
import type { ConstraintColumnReference } from "@voltis/modules/Database/Schema/Types/ConstraintColumnReference";

/**
 * Declares a unique constraint over the table's own columns —
 * `unique(users.teamId, users.email)` — chained with
 * `.nullsNotDistinct()` and `.name()`. Used inside the `uniques`
 * callback of `table()`; a single column's constraint is `.unique()`
 * on the column. Recorded only, nothing creates it.
 */
export function unique(...columns: readonly ConstraintColumnReference[]): UniqueConstraintDefinition
{
    return UniqueConstraintDefinition.over(columns);
}
