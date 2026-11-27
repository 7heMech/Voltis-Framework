import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import type { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";

/**
 * Reads what the session table's name reaches on the connection's search
 * path (`SearchPathTableInspector`), judged against the columns the
 * session writes and the type of `user_id`: a table whose `user_id` is not
 * of the type `session.userIdType` asks for is `mismatched`, though it
 * lacks no column. An extra column an app added is its own business.
 */
export class SessionTableInspector
{
    public static readonly displayName: string = "SessionTableInspector";

    private readonly inspector: SearchPathTableInspector;

    public constructor(
        connection: DatabaseConnection,
        private readonly tableName: string,
        private readonly userIdType: SessionUserIdType
    )
    {
        this.inspector = new SearchPathTableInspector(connection);
    }

    public async inspect(): Promise<TableInspection>
    {
        const inspection = await this.inspector.inspect(this.tableName, SessionSchemaSql.columnNames());

        if (inspection.state !== "installed")
        {
            return inspection;
        }

        const userIdColumnType = inspection.columnTypes.get(SessionSchemaSql.USER_ID_COLUMN) ?? null;

        if (userIdColumnType === SessionSchemaSql.userIdColumnTypeOf(this.userIdType))
        {
            return inspection;
        }

        return { ...inspection, state: "mismatched", missingColumns: [] };
    }
}
