import type { ReferencesThunk } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { ReferentialActionFacts } from "@voltis/modules/Database/Schema/Types/ReferentialActionFacts";

/**
 * What a `.references(...)` declaration records: the target thunk,
 * stored uncalled, and the foreign key's actions and deferrability.
 */
export type ColumnReferenceFacts = ReferentialActionFacts & {
    readonly target: ReferencesThunk;
};
