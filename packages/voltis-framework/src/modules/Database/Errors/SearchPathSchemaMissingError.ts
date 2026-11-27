import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown when a framework module's install command finds that the first
 * schema the connection's search path names, `$user` and `pg_temp` aside
 * (Postgres passes over either when the schema does not exist), is one the
 * connection cannot use: no schema of that name exists, or the connection's
 * role has no USAGE privilege on it. Postgres passes over such a schema, so
 * a `create table` naming no schema would create the table in the next
 * schema on the path instead, or nowhere. Nothing was changed.
 */
export class SearchPathSchemaMissingError extends DatabaseError
{
    public static override readonly displayName: string = "SearchPathSchemaMissingError";

    public override readonly code = "database-search-path-schema-missing" as const;

    public readonly tableName: string;

    /** The schema the search path names first, which the connection cannot use. */
    public readonly schemaName: string;

    /** Where a `create table` naming no schema would create the table instead, or `null` when no schema on the path can be used. */
    public readonly creationSchema: string | null;

    public constructor(tableName: string, schemaName: string, creationSchema: string | null, options?: { cause?: unknown })
    {
        const consequence = creationSchema === null
            ? "and no later schema on the path can be used either, so there is no schema to create it in"
            : `so a 'create table' naming no schema would create it in '${creationSchema}' instead`;

        super(
            `The table '${tableName}' was not installed: the connection's search path names the schema '${schemaName}' ` +
            `first, but no schema '${schemaName}' exists that the connection can use, ${consequence}. Nothing was ` +
            `changed. Create the schema '${schemaName}' (or grant the connection's role USAGE on it), or change the ` +
            "connection's searchPath setting in config/database.ts to name the schema the table belongs in first.",
            options
        );
        this.name = "SearchPathSchemaMissingError";
        this.tableName = tableName;
        this.schemaName = schemaName;
        this.creationSchema = creationSchema;
    }
}
