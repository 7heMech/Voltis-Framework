import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown when a connection name reaches the manager that does not
 * exist in `database.connections` — `db("anlaytics")` and the like.
 * The message lists the configured names so the typo is visible at
 * the failure site without opening the config file.
 */
export class UnknownConnectionError extends DatabaseError
{
    public static override readonly displayName: string = "UnknownConnectionError";

    public override readonly code = "database-unknown-connection" as const;
    public readonly connectionName: string;
    public readonly configuredConnectionNames: readonly string[];

    public constructor(
        connectionName: string,
        configuredConnectionNames: readonly string[],
        options?: { cause?: unknown }
    )
    {
        super(
            `No database connection named '${connectionName}' is configured. ` +
            `Configured connections: ` +
            `${configuredConnectionNames.length === 0 ? "(none)" : configuredConnectionNames.join(", ")}.`,
            options
        );
        this.name = "UnknownConnectionError";
        this.connectionName = connectionName;
        this.configuredConnectionNames = configuredConnectionNames;
    }
}
