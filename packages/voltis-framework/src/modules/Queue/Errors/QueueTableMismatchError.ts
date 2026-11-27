import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { UnusableTableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import { UnusableTableMessage } from "@voltis/modules/Database/Schema/Inspection/UnusableTableMessage";
import type { QueueTableKey } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * One of a database queue connection's table names reaches something the
 * queue cannot use: a table of another shape, or a relation that is not a
 * table. It is left as it is, and nothing is created beside it: a table
 * created in another schema would either never be reached or hide it. The
 * message names the schema it is in and the setting to change, and every
 * name it advises acting on carries that schema. An app's own `jobs`
 * table is the usual cause.
 */
export class QueueTableMismatchError extends QueueError
{
    public static override readonly displayName: string = "QueueTableMismatchError";

    public override readonly code = "queue-table-mismatch" as const;

    public readonly connectionName: string;
    public readonly tableName: string;

    /** The schema the table name reaches it in. */
    public readonly schemaName: string;

    /** What the table name reaches: `table` for a table of another shape, or a `view`, a `sequence` and the like. */
    public readonly relationKind: string;

    /** The columns the queue needs that the table lacks, or none for a relation that is not a table. */
    public readonly missingColumns: readonly string[];

    public constructor(
        connectionName: string,
        tableKey: QueueTableKey,
        unusable: UnusableTableInspection,
        options?: { cause?: unknown }
    )
    {
        super(
            UnusableTableMessage.compose(unusable, {
                owner: `queue connection '${connectionName}'`,
                installCommand: `bun voltis queue:install-tables --connection=${connectionName}`,
                tableSetting: `queue.connections.${connectionName}.tables.${tableKey}`,
                dropConsequence: "which loses the rows it holds",
            }),
            options
        );
        this.name = "QueueTableMismatchError";
        this.connectionName = connectionName;
        this.tableName = unusable.tableName;
        this.schemaName = unusable.schemaName;
        this.relationKind = SearchPathTableInspector.relationKindOf(unusable);
        this.missingColumns = unusable.state === "mismatched" ? unusable.missingColumns : [];
    }
}
