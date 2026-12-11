import type { ConstraintDeferrability } from "#voltis/modules/Database/Types/ConstraintDeferrability";
import type { ForeignKeyAction } from "#voltis/modules/Database/Types/ForeignKeyAction";

/**
 * The second argument of `.references(() => other.column, options)`:
 * the referential actions and the deferrability of the foreign key the
 * reference declares. Every key is optional — an omitted action is the
 * server's `NO ACTION`, an omitted deferrability declares the
 * constraint not deferrable — and each is validated at declaration.
 */
export type ReferenceOptions = {
    readonly onDelete?: ForeignKeyAction;
    readonly onUpdate?: ForeignKeyAction;
    readonly deferrable?: ConstraintDeferrability;
};
