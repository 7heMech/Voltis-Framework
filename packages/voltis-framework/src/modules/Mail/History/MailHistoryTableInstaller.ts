import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { MailHistoryTableMismatchError } from "@voltis/modules/Mail/Errors/MailHistoryTableMismatchError";
import { MailHistorySchemaSql } from "@voltis/modules/Mail/History/MailHistorySchemaSql";
import { MailHistoryTableInspector } from "@voltis/modules/Mail/History/MailHistoryTableInspector";
import type { MailHistoryTableInstallReport } from "@voltis/modules/Mail/Types/MailHistoryTableInstallReport";

/**
 * Creates the mail history table. Its statements run as one, so a
 * failure leaves nothing half made.
 *
 * It refuses a table of the same name with another shape first, since
 * `create table if not exists` would silently keep it.
 */
export class MailHistoryTableInstaller
{
    public static readonly displayName: string = "MailHistoryTableInstaller";

    private readonly inspector: MailHistoryTableInspector;

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly tableName: string
    )
    {
        this.inspector = new MailHistoryTableInspector(connection, tableName);
    }

    public schemaSql(): string
    {
        return MailHistorySchemaSql.render(this.tableName);
    }

    public async install(): Promise<MailHistoryTableInstallReport>
    {
        const tableState = await this.inspector.inspect();

        if (tableState.state === "mismatched")
        {
            throw new MailHistoryTableMismatchError(this.tableName, tableState.missingColumns);
        }

        await this.connection.write.unsafeRaw(this.schemaSql());

        return {
            tableName: this.tableName,
            outcome: tableState.state === "absent" ? "created" : "already-installed",
        };
    }
}
