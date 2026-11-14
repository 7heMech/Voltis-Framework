import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import type {
    QueueTableKey,
    ResolvedQueueTableNames,
} from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import type { QueueTableState } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableState";

/**
 * Reads what the database holds under the queue's table names, from the write
 * side, since a replica can lag behind an install. It looks at column names
 * alone, and a table may hold more than the queue needs.
 */
export class QueueTableInspector
{
    public static readonly displayName: string = "QueueTableInspector";

    private static readonly COLUMNS_OF_TABLE_SQL: string =
        "select attname::text as name from pg_attribute " +
        "where attrelid = to_regclass($1) and attnum > 0 and not attisdropped";

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly names: ResolvedQueueTableNames
    ) {}

    public async inspect(): Promise<readonly QueueTableState[]>
    {
        return await Promise.all([
            this.inspectTable("jobs"),
            this.inspectTable("failed"),
            this.inspectTable("finished"),
            this.inspectTable("schedules"),
        ]);
    }

    private async inspectTable(tableKey: QueueTableKey): Promise<QueueTableState>
    {
        const tableName = this.names[tableKey];
        const columnRows = await this.connection.write.select<{ name: string }>(
            QueueTableInspector.COLUMNS_OF_TABLE_SQL,
            [QueueSchemaSql.quoteIdentifier(tableName)]
        );

        if (columnRows.length === 0)
        {
            return { tableKey: tableKey, tableName: tableName, state: "absent", missingColumns: [] };
        }

        const presentColumns = new Set(columnRows.map((columnRow) => columnRow.name));
        const missingColumns = QueueSchemaSql.columnNamesOf(tableKey)
            .filter((columnName) => presentColumns.has(columnName) === false);

        return {
            tableKey: tableKey,
            tableName: tableName,
            state: missingColumns.length === 0 ? "installed" : "mismatched",
            missingColumns: missingColumns,
        };
    }
}
