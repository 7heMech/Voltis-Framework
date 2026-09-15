import type { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";
import type { ForeignKeyAction } from "@voltis/modules/Database/Types/ForeignKeyAction";
import type { ReferencesThunk } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * What a `.references(...)` declaration records: the target thunk,
 * stored uncalled, and the foreign key's actions and deferrability —
 * `null` where the option was omitted, so a reader can tell the server
 * default apart from a stated one.
 */
export type ColumnReferenceFacts = {
    readonly target: ReferencesThunk;
    readonly onDelete: ForeignKeyAction | null;
    readonly onUpdate: ForeignKeyAction | null;
    readonly deferrable: ConstraintDeferrability | null;
};
