import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableInstallStep } from "@voltis/modules/Database/Schema/Inspection/Types/TableInstallStep";
import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTableInspector } from "@voltis/modules/Queue/Drivers/Database/QueueTableInspector";
import type { QueueTableInstallReport } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableInstallReport";
import type {
    QueueTableKey,
    ResolvedQueueTableNames,
} from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { QueueTableMismatchError } from "@voltis/modules/Queue/Errors/QueueTableMismatchError";

/** One of the queue's tables, with what an install does with it. */
type PlannedTable = {
    readonly tableKey: QueueTableKey;
    readonly installStep: TableInstallStep;
};

/**
 * Creates a connection's tables. It creates every one that is not
 * installed, so turning finished jobs on later needs no install, and its
 * statements run as one, so a failure leaves nothing half made.
 *
 * It first reads what each table name reaches on the search path
 * (`SearchPathTableInspector`). It refuses, before running anything, a
 * table of another shape, or a relation that is not a table, since
 * `create table if not exists` would silently keep it, and runs nothing
 * for a table already installed in another schema, which a new table
 * would hide.
 */
export class QueueTableInstaller
{
    public static readonly displayName: string = "QueueTableInstaller";

    private readonly inspector: QueueTableInspector;

    public constructor(
        private readonly queueConnectionName: string,
        private readonly connection: DatabaseConnection,
        private readonly names: ResolvedQueueTableNames
    )
    {
        this.inspector = new QueueTableInspector(connection, names);
    }

    public schemaSql(): string
    {
        return QueueSchemaSql.render(this.names);
    }

    public async install(): Promise<QueueTableInstallReport>
    {
        const plannedTables = (await this.inspector.inspect()).map((tableState) => ({
            tableKey: tableState.tableKey,
            installStep: SearchPathTableInspector.installStepFor(tableState.inspection),
        }));

        for (const plannedTable of plannedTables)
        {
            if (plannedTable.installStep.step === "refuse")
            {
                throw new QueueTableMismatchError(this.queueConnectionName, plannedTable.tableKey, plannedTable.installStep.unusable);
            }
        }

        const tablesToRun = plannedTables
            .filter((plannedTable) => plannedTable.installStep.step === "create" || plannedTable.installStep.step === "ensure")
            .map((plannedTable) => plannedTable.tableKey);

        if (tablesToRun.length > 0)
        {
            await this.connection.write.unsafeRaw(QueueSchemaSql.renderTables(this.names, tablesToRun));
        }

        return this.reportOf(plannedTables);
    }

    private reportOf(plannedTables: readonly PlannedTable[]): QueueTableInstallReport
    {
        const createdTables: string[] = [];
        const existingTables: string[] = [];

        for (const { tableKey, installStep } of plannedTables)
        {
            const tableName = this.names[tableKey];

            if (installStep.step === "create")
            {
                createdTables.push(SearchPathTableInspector.qualifiedName(installStep.schemaName, tableName));
            }
            else if (installStep.step === "ensure" || installStep.step === "keep")
            {
                existingTables.push(SearchPathTableInspector.qualifiedName(installStep.schemaName, tableName));
            }
        }

        return { createdTables: createdTables, existingTables: existingTables };
    }
}
