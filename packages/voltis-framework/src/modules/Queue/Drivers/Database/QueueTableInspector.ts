import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import type {
    QueueTableKey,
    ResolvedQueueTableNames,
} from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import type { QueueTableState } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableState";

/**
 * Reads what each of the queue's table names reaches on the connection's
 * search path (`SearchPathTableInspector`), judged against the columns
 * the queue needs in that table. It looks at column names alone, and a
 * table may hold more than the queue needs.
 */
export class QueueTableInspector
{
    public static readonly displayName: string = "QueueTableInspector";

    private static readonly TABLE_KEYS: readonly QueueTableKey[] = ["jobs", "failed", "finished", "schedules"];

    private readonly inspector: SearchPathTableInspector;

    public constructor(
        connection: DatabaseConnection,
        private readonly names: ResolvedQueueTableNames
    )
    {
        this.inspector = new SearchPathTableInspector(connection);
    }

    public async inspect(): Promise<readonly QueueTableState[]>
    {
        return await Promise.all(QueueTableInspector.TABLE_KEYS.map(async (tableKey) => await this.inspectTable(tableKey)));
    }

    private async inspectTable(tableKey: QueueTableKey): Promise<QueueTableState>
    {
        return {
            tableKey: tableKey,
            inspection: await this.inspector.inspect(this.names[tableKey], QueueSchemaSql.columnNamesOf(tableKey)),
        };
    }
}
