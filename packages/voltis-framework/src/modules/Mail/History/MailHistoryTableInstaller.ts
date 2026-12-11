import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "#voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import { MailHistoryTableMismatchError } from "#voltis/modules/Mail/Errors/MailHistoryTableMismatchError";
import { MailHistorySchemaSql } from "#voltis/modules/Mail/History/MailHistorySchemaSql";
import type { MailHistoryTableInstallReport } from "#voltis/modules/Mail/Types/MailHistoryTableInstallReport";

/**
 * Creates the mail history table. Its statements run as one, so a
 * failure leaves nothing half made.
 *
 * It first reads what the table name reaches on the search path
 * (`SearchPathTableInspector`). It refuses a table of another shape, or a
 * relation that is not a table, since `create table if not exists` would
 * silently keep it, and runs nothing for a table already installed in
 * another schema, which a new table would hide.
 */
export class MailHistoryTableInstaller
{
    public static readonly displayName: string = "MailHistoryTableInstaller";

    private readonly inspector: SearchPathTableInspector;

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly tableName: string
    )
    {
        this.inspector = new SearchPathTableInspector(connection);
    }

    public schemaSql(): string
    {
        return MailHistorySchemaSql.render(this.tableName);
    }

    public async install(): Promise<MailHistoryTableInstallReport>
    {
        const inspection = await this.inspector.inspect(this.tableName, MailHistorySchemaSql.columnNames());
        const installStep = SearchPathTableInspector.installStepFor(inspection);

        if (installStep.step === "refuse")
        {
            throw new MailHistoryTableMismatchError(installStep.unusable);
        }

        if (installStep.step === "keep")
        {
            return { tableName: this.tableName, schemaName: installStep.schemaName, outcome: "already-installed" };
        }

        await this.connection.write.unsafeRaw(this.schemaSql());

        if (installStep.step === "ensure")
        {
            return { tableName: this.tableName, schemaName: installStep.schemaName, outcome: "already-installed" };
        }

        return { tableName: this.tableName, schemaName: installStep.schemaName, outcome: "created" };
    }
}
