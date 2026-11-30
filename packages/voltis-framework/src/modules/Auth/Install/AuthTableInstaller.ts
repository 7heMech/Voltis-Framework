import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthTableMismatchError } from "@voltis/modules/Auth/Errors/AuthTableMismatchError";
import { AuthSchemaSql } from "@voltis/modules/Auth/Install/AuthSchemaSql";
import { AuthTableInspector } from "@voltis/modules/Auth/Install/AuthTableInspector";
import type { AuthTableInstallReport } from "@voltis/modules/Auth/Types/AuthTableInstallReport";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * Creates the users table, with the framework's columns. Its statements
 * run as one, so a failure leaves nothing half made, and it can run
 * again safely: a table that is already there is never altered.
 *
 * It first reads what the table's name reaches on the search path
 * (`AuthTableInspector`). It refuses a table of another shape, or a
 * relation that is not a table, since `create table if not exists`
 * would silently keep it, and runs nothing for a table already
 * installed in another schema, which a new table would hide.
 *
 * It ends by naming the columns the declaration has and the table
 * lacks: the app's own, which the app adds to the database itself.
 */
export class AuthTableInstaller
{
    public static readonly displayName: string = "AuthTableInstaller";

    private readonly inspector: AuthTableInspector;

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly usersTable: TableDefinition
    )
    {
        this.inspector = new AuthTableInspector(connection, usersTable);
    }

    public schemaSql(): string
    {
        return AuthSchemaSql.render(this.usersTable);
    }

    public async install(): Promise<AuthTableInstallReport>
    {
        // The statements name the table without a schema, as every read
        // and write of it does, so a table declared in a schema of its
        // own is not one this install can place.
        if (this.usersTable.schema !== null)
        {
            throw new AuthConfigInvalidError(
                "the users table",
                `it is declared in the schema '${this.usersTable.schema}', and auth:install-tables creates a table on the ` +
                "connection's search path only. Create the table by hand, from the SQL 'bun voltis auth:install-tables --print' shows."
            );
        }

        const inspection = await this.inspector.inspect();
        const installStep = SearchPathTableInspector.installStepFor(inspection);

        if (installStep.step === "refuse")
        {
            throw new AuthTableMismatchError(
                installStep.unusable,
                installStep.unusable.state === "mismatched" ? this.inspector.keyTypeProblemOf(installStep.unusable) : null
            );
        }

        if (installStep.step !== "keep")
        {
            await this.connection.write.unsafeRaw(this.schemaSql());
        }

        return {
            tableName: this.usersTable.name,
            schemaName: installStep.schemaName,
            outcome: installStep.step === "create" ? "created" : "already-installed",
            declaredColumnsNotInDatabase: await this.declaredColumnsNotInDatabase(),
        };
    }

    /**
     * Read from the table as it now stands, so it is right for a table
     * just created and for one that was already there.
     */
    private async declaredColumnsNotInDatabase(): Promise<readonly string[]>
    {
        const inspection = await this.inspector.inspect();

        return inspection.state === "installed" || inspection.state === "mismatched"
            ? this.inspector.declaredColumnsNotIn(inspection)
            : [];
    }
}
