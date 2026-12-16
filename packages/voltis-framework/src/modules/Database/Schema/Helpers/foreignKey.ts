import { ForeignKeyColumnsStep } from "#voltis/modules/Database/Schema/Constraints/ForeignKeyColumnsStep";
import type { ConstraintColumnReference } from "#voltis/modules/Database/Schema/Types/ConstraintColumnReference";

/**
 * Declares a composite foreign key over the table's own columns —
 * `foreignKey(i.userId, i.teamId).references(() => [memberships.userId, memberships.teamId], { onDelete: 'cascade' })`
 * — chained with `.name()`. The target is one table's key, one column
 * per referencing column, in order, and each pair shares a type. Used
 * inside the `foreignKeys` callback of `table()`; a single-column key
 * is `.references()` on the column. Recorded only, nothing creates it.
 */
export function foreignKey(...columns: readonly ConstraintColumnReference[]): ForeignKeyColumnsStep
{
    return ForeignKeyColumnsStep.over(columns);
}
