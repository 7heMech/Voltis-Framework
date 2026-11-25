import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { MailHistorySchemaSql } from "@voltis/modules/Mail/History/MailHistorySchemaSql";
import type { MailHistoryTableState } from "@voltis/modules/Mail/Types/MailHistoryTableState";

/**
 * Reads the mail history table's shape from the database, on the write
 * side, since a replica can lag behind an install. It looks at the names
 * of the columns the history writes: an extra column an app added is its
 * own business.
 */
export class MailHistoryTableInspector
{
    public static readonly displayName: string = "MailHistoryTableInspector";

    private static readonly COLUMNS_OF_TABLE_SQL: string =
        "select attname::text as name from pg_attribute " +
        "where attrelid = to_regclass($1) and attnum > 0 and not attisdropped";

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly tableName: string
    ) {}

    public async inspect(): Promise<MailHistoryTableState>
    {
        const columnRows = await this.connection.write.select<{ name: string }>(
            MailHistoryTableInspector.COLUMNS_OF_TABLE_SQL,
            [MailHistorySchemaSql.quoteIdentifier(this.tableName)]
        );

        if (columnRows.length === 0)
        {
            return { state: "absent", tableName: this.tableName };
        }

        const presentColumns = new Set(columnRows.map((columnRow) => columnRow.name));
        const missingColumns = MailHistorySchemaSql.columnNames()
            .filter((columnName) => presentColumns.has(columnName) === false);

        if (missingColumns.length > 0)
        {
            return { state: "mismatched", tableName: this.tableName, missingColumns: missingColumns };
        }

        return { state: "installed", tableName: this.tableName };
    }
}
