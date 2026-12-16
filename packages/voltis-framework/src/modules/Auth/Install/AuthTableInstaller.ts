import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthTableMismatchError } from "#voltis/modules/Auth/Errors/AuthTableMismatchError";
import { AuthSchemaSql } from "#voltis/modules/Auth/Install/AuthSchemaSql";
import { AuthTableInspector } from "#voltis/modules/Auth/Install/AuthTableInspector";
import type { AuthTableInstallReport } from "#voltis/modules/Auth/Types/AuthTableInstallReport";
import type { AuthTableKey } from "#voltis/modules/Auth/Types/AuthTableKey";
import type { AuthTableNames } from "#voltis/modules/Auth/Types/AuthTableNames";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "#voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableInstallStep } from "#voltis/modules/Database/Schema/Inspection/Types/TableInstallStep";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";

/** One of auth's tables, with what an install does with it. */
type PlannedTable = {
    readonly tableKey: AuthTableKey;
    readonly tableName: string;
    readonly installStep: TableInstallStep;
};

/**
 * Creates auth's tables: the app's users table, with the framework's
 * columns, and the three tables auth keeps its links and codes in. Its
 * statements run as one, so a failure leaves nothing half made, and it
 * can run again safely: a table that is already there is never altered.
 *
 * It first reads what each table's name reaches on the search path
 * (`AuthTableInspector`). It refuses a table of another shape, or a
 * relation that is not a table, since `create table if not exists`
 * would silently keep it, and runs nothing for a table already
 * installed in another schema, which a new table would hide. One table
 * refused means none is created.
 *
 * It ends by naming the columns the users table's declaration has and
 * the table lacks: the app's own, which the app adds to the database
 * itself.
 */
export class AuthTableInstaller
{
    public static readonly displayName: string = "AuthTableInstaller";

    private readonly inspector: AuthTableInspector;

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly usersTable: TableDefinition,
        private readonly tableNames: AuthTableNames
    )
    {
        this.inspector = new AuthTableInspector(connection, usersTable, tableNames);
    }

    public schemaSql(): string
    {
        return AuthSchemaSql.render(this.usersTable, this.tableNames);
    }

    public async install(): Promise<AuthTableInstallReport>
    {
        // The statements name each table without a schema, as every read
        // and write does, so a users table declared in a schema of its
        // own is not one this install can place.
        if (this.usersTable.schema !== null)
        {
            throw new AuthConfigInvalidError(
                "the users table",
                `it is declared in the schema '${this.usersTable.schema}', and auth:install-tables creates a table on the ` +
                "connection's search path only. Create the tables by hand, from the SQL 'bun voltis auth:install-tables --print' shows."
            );
        }

        const tableStates = await this.inspector.inspect();
        const plannedTables: PlannedTable[] = [];

        for (const tableState of tableStates)
        {
            const installStep = SearchPathTableInspector.installStepFor(tableState.inspection);

            if (installStep.step === "refuse")
            {
                throw new AuthTableMismatchError(tableState.tableKey, installStep.unusable, tableState.columnTypeProblem);
            }

            plannedTables.push({ tableKey: tableState.tableKey, tableName: tableState.tableName, installStep: installStep });
        }

        const tablesToRun = plannedTables
            .filter((plannedTable) => plannedTable.installStep.step === "create" || plannedTable.installStep.step === "ensure")
            .map((plannedTable) => plannedTable.tableKey);

        if (tablesToRun.length > 0)
        {
            await this.connection.write.unsafeRaw(AuthSchemaSql.renderTables(this.usersTable, this.tableNames, tablesToRun));
        }

        return {
            ...AuthTableInstaller.tablesByOutcome(plannedTables),
            usersTableName: AuthTableInstaller.qualifiedNameOf(plannedTables[0] as PlannedTable),
            declaredColumnsNotInDatabase: await this.declaredColumnsNotInDatabase(),
        };
    }

    private static tablesByOutcome(
        plannedTables: readonly PlannedTable[]
    ): Pick<AuthTableInstallReport, "createdTables" | "existingTables">
    {
        const createdTables: string[] = [];
        const existingTables: string[] = [];

        for (const plannedTable of plannedTables)
        {
            if (plannedTable.installStep.step === "create")
            {
                createdTables.push(AuthTableInstaller.qualifiedNameOf(plannedTable));
            }
            else
            {
                existingTables.push(AuthTableInstaller.qualifiedNameOf(plannedTable));
            }
        }

        return { createdTables: createdTables, existingTables: existingTables };
    }

    /** A planned table's name with its schema. Only a table that was not refused is ever planned. */
    private static qualifiedNameOf(plannedTable: PlannedTable): string
    {
        const schemaName = plannedTable.installStep.step === "refuse"
            ? plannedTable.installStep.unusable.schemaName
            : plannedTable.installStep.schemaName;

        return SearchPathTableInspector.qualifiedName(schemaName, plannedTable.tableName);
    }

    /**
     * Read from the users table as it now stands, so it is right for a
     * table just created and for one that was already there.
     */
    private async declaredColumnsNotInDatabase(): Promise<readonly string[]>
    {
        const { inspection } = await this.inspector.inspectTable("users");

        return inspection.state === "installed" || inspection.state === "mismatched"
            ? this.inspector.declaredColumnsNotIn(inspection)
            : [];
    }
}
