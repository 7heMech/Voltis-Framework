import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/** A database queue connection's tables do not exist yet. */
export class QueueTablesMissingError extends QueueError
{
    public static override readonly displayName: string = "QueueTablesMissingError";

    public override readonly code = "queue-tables-missing" as const;

    public readonly connectionName: string;
    public readonly tableNames: readonly string[];

    public constructor(connectionName: string, tableNames: readonly string[], options?: { cause?: unknown })
    {
        super(
            `Queue connection '${connectionName}' is missing one or more of its tables: ${tableNames.join(", ")}. ` +
            `Create them with 'queue:install-tables --connection=${connectionName}', adding '--print' to see the SQL.`,
            options
        );
        this.name = "QueueTablesMissingError";
        this.connectionName = connectionName;
        this.tableNames = tableNames;
    }
}
