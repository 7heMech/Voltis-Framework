import type { ConstraintDeferrability } from "#voltis/modules/Database/Types/ConstraintDeferrability";
import type { ForeignKeyAction } from "#voltis/modules/Database/Types/ForeignKeyAction";

/**
 * A foreign key's actions and deferrability as recorded — `null` where
 * the option was omitted, so a reader can tell the server default apart
 * from a stated one.
 */
export type ReferentialActionFacts = {
    readonly onDelete: ForeignKeyAction | null;
    readonly onUpdate: ForeignKeyAction | null;
    readonly deferrable: ConstraintDeferrability | null;
};
