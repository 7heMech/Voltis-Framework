import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * A planned write once its statement has run and the answer matched the
 * plan: an INSERT with the row it returned and the whole key that row
 * holds, an UPDATE that changed its one row — or a retirement that found
 * its row already retired or gone — a DELETE of a removed row, or the
 * DELETE of the part rows a removed owner held. A commit's statements
 * produce one for each write they ran.
 */
export type ExecutedWrite =
    | {
        readonly operation: "insert";
        readonly write: Extract<PlannedWrite, { readonly operation: "insert" }>;
        readonly storedRow: DatabaseRow;
        readonly storedKey: RecordedKey;
    }
    | {
        readonly operation: "update";
        readonly write: Extract<PlannedWrite, { readonly operation: "update" }>;

        /** Whether the UPDATE changed its row: `false` only for a retirement whose row was already retired or gone. */
        readonly updatedRow: boolean;
    }
    | {
        readonly operation: "delete";
        readonly write: Extract<PlannedWrite, { readonly operation: "delete" }>;
    }
    | {
        readonly operation: "delete-parts";
        readonly write: Extract<PlannedWrite, { readonly operation: "delete-parts" }>;
    };
