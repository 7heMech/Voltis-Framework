import type { ConstraintColumn } from "@voltis/modules/Database/Schema/Types/ConstraintColumn";
import type { ReferencedColumnIdentity } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { ReferentialActionFacts } from "@voltis/modules/Database/Schema/Types/ReferentialActionFacts";

/**
 * A foreign key as the table recorded it: the referencing columns and a
 * thunk to the referenced ones, stored uncalled, one identity per
 * referencing column.
 */
export type ResolvedForeignKey = ReferentialActionFacts & {
    readonly name: string;
    readonly columns: readonly ConstraintColumn[];
    readonly target: () => readonly ReferencedColumnIdentity[];
};
