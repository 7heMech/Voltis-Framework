import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import type { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import type { SessionTableState } from "@voltis/modules/Session/Types/SessionTableState";

/**
 * Reads the session table's shape from the database, on the write side,
 * since a replica can lag behind an install. It looks at the names of the
 * columns the session writes and at the type of `user_id`: an extra
 * column an app added is its own business.
 */
export class SessionTableInspector
{
    public static readonly displayName: string = "SessionTableInspector";

    private static readonly COLUMNS_OF_TABLE_SQL: string =
        "select attname::text as name, format_type(atttypid, atttypmod) as type from pg_attribute " +
        "where attrelid = to_regclass($1) and attnum > 0 and not attisdropped";

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly tableName: string,
        private readonly userIdType: SessionUserIdType
    ) {}

    public async inspect(): Promise<SessionTableState>
    {
        const columnRows = await this.connection.write.select<{ name: string; type: string }>(
            SessionTableInspector.COLUMNS_OF_TABLE_SQL,
            [SessionSchemaSql.quoteIdentifier(this.tableName)]
        );

        if (columnRows.length === 0)
        {
            return { state: "absent", tableName: this.tableName };
        }

        const columnTypesByName = new Map(columnRows.map((columnRow) => [columnRow.name, columnRow.type]));
        const missingColumns = SessionSchemaSql.columnNames().filter((columnName) => columnTypesByName.has(columnName) === false);
        const userIdColumnType = columnTypesByName.get(SessionSchemaSql.USER_ID_COLUMN) ?? null;

        if (missingColumns.length > 0 || userIdColumnType !== SessionSchemaSql.userIdColumnTypeOf(this.userIdType))
        {
            return {
                state: "mismatched",
                tableName: this.tableName,
                missingColumns: missingColumns,
                userIdColumnType: userIdColumnType,
            };
        }

        return { state: "installed", tableName: this.tableName };
    }
}
