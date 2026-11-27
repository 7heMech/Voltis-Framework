import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown when a framework module's install command would create a table,
 * but no schema the connection's search path names exists, so a `create
 * table` naming no schema has nowhere to create it. Nothing was changed.
 */
export class NoCreationSchemaError extends DatabaseError
{
    public static override readonly displayName: string = "NoCreationSchemaError";

    public override readonly code = "database-no-creation-schema" as const;

    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `The table '${tableName}' cannot be created: no schema the connection's search path names exists, so ` +
            "there is no schema to create it in. Nothing was changed. Create the schema, or name one that exists in " +
            "the connection's searchPath setting in config/database.ts.",
            options
        );
        this.name = "NoCreationSchemaError";
        this.tableName = tableName;
    }
}
