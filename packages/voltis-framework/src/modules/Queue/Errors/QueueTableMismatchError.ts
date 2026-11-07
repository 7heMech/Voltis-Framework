import type { QueueTableState } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableState";
import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * A table under one of a database queue connection's names is not the queue's.
 * It is left as it is, and the setting to change is named: an app's own `jobs`
 * table is the usual cause.
 */
export class QueueTableMismatchError extends QueueError
{
    public static override readonly displayName: string = "QueueTableMismatchError";

    public override readonly code = "queue-table-mismatch" as const;

    public readonly connectionName: string;
    public readonly tableName: string;
    public readonly missingColumns: readonly string[];

    public constructor(connectionName: string, tableState: QueueTableState, options?: { cause?: unknown })
    {
        super(
            `Queue connection '${connectionName}' cannot use the table '${tableState.tableName}': it exists, ` +
            `but lacks the columns ${tableState.missingColumns.join(", ")}, so it is not the queue's. Nothing was ` +
            `changed. Give the queue another table with the setting ` +
            `queue.connections.${connectionName}.tables.${tableState.tableKey}.`,
            options
        );
        this.name = "QueueTableMismatchError";
        this.connectionName = connectionName;
        this.tableName = tableState.tableName;
        this.missingColumns = tableState.missingColumns;
    }
}
