import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTableInspector } from "@voltis/modules/Queue/Drivers/Database/QueueTableInspector";
import type { QueueTableInstallReport } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableInstallReport";
import type { ResolvedQueueTableNames } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { QueueTableMismatchError } from "@voltis/modules/Queue/Errors/QueueTableMismatchError";

/**
 * Creates a connection's tables. It always creates all of them, so turning
 * finished jobs on later needs no install, and its statements run as one, so a
 * failure leaves nothing half made.
 *
 * It refuses a table of the same name with another shape first, since
 * `create table if not exists` would silently keep it.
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
        const tableStates = await this.inspector.inspect();

        for (const tableState of tableStates)
        {
            if (tableState.state === "mismatched")
            {
                throw new QueueTableMismatchError(this.queueConnectionName, tableState);
            }
        }

        await this.connection.write.unsafeRaw(this.schemaSql());

        return {
            createdTables: tableStates.filter((state) => state.state === "absent").map((state) => state.tableName),
            existingTables: tableStates.filter((state) => state.state === "installed").map((state) => state.tableName),
        };
    }
}
