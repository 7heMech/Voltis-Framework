import type { QueueTableKey } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";

/**
 * What the database holds under one of the queue's table names:
 *
 * - `absent`: nothing.
 * - `installed`: a table with every column the queue needs.
 * - `mismatched`: something else, lacking `missingColumns`.
 */
export type QueueTableState = {
    readonly tableKey: QueueTableKey;
    readonly tableName: string;
    readonly state: "absent" | "installed" | "mismatched";
    readonly missingColumns: readonly string[];
};
