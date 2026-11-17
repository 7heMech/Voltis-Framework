import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionTableInspector } from "@voltis/modules/Session/Drivers/Database/SessionTableInspector";
import type { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionTableMismatchError } from "@voltis/modules/Session/Errors/SessionTableMismatchError";
import type { SessionTableInstallReport } from "@voltis/modules/Session/Types/SessionTableInstallReport";

/**
 * Creates the session table. Its statements run as one, so a failure
 * leaves nothing half made.
 *
 * It refuses a table of the same name with another shape first, since
 * `create table if not exists` would silently keep it.
 */
export class SessionTableInstaller
{
    public static readonly displayName: string = "SessionTableInstaller";

    private readonly inspector: SessionTableInspector;

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly tableName: string,
        private readonly userIdType: SessionUserIdType
    )
    {
        this.inspector = new SessionTableInspector(connection, tableName, userIdType);
    }

    public schemaSql(): string
    {
        return SessionSchemaSql.render(this.tableName, this.userIdType);
    }

    public async install(): Promise<SessionTableInstallReport>
    {
        const tableState = await this.inspector.inspect();

        if (tableState.state === "mismatched")
        {
            throw new SessionTableMismatchError(
                this.tableName,
                tableState.missingColumns,
                tableState.userIdColumnType,
                SessionSchemaSql.userIdColumnTypeOf(this.userIdType)
            );
        }

        await this.connection.write.unsafeRaw(this.schemaSql());

        return {
            tableName: this.tableName,
            outcome: tableState.state === "absent" ? "created" : "already-installed",
        };
    }
}
