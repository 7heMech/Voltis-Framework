import type { TableInspection } from "#voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import type { QueueTableKey } from "#voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";

/** What one of the queue's table names reaches on the connection's search path. */
export type QueueTableState = {
    readonly tableKey: QueueTableKey;
    readonly inspection: TableInspection;
};
