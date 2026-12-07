import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionTableInspector } from "@voltis/modules/Session/Drivers/Database/SessionTableInspector";
import type { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionTableMismatchError } from "@voltis/modules/Session/Errors/SessionTableMismatchError";
import type { SessionTableInstallReport } from "@voltis/modules/Session/Types/SessionTableInstallReport";
import type { TableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";

/**
 * Creates the session table. Its statements run as one, so a failure
 * leaves nothing half made.
 *
 * It first reads what the table name reaches on the search path
 * (`SessionTableInspector`). It refuses a table of another shape, or a
 * relation that is not a table, since `create table if not exists` would
 * silently keep it, and runs nothing for a table already installed in
 * another schema, which a new table would hide.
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

    /**
     * What the table's name reaches now, judged as an install judges
     * it, for code that asks whether the table is installed without
     * installing it.
     */
    public async inspect(): Promise<TableInspection>
    {
        return await this.inspector.inspect();
    }

    public async install(): Promise<SessionTableInstallReport>
    {
        const installStep = SearchPathTableInspector.installStepFor(await this.inspector.inspect());

        if (installStep.step === "refuse")
        {
            throw new SessionTableMismatchError(installStep.unusable, SessionSchemaSql.userIdColumnTypeOf(this.userIdType));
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
