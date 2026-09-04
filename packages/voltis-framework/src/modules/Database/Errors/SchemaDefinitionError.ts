import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A table or column DECLARATION is wrong — a mistake in code, never in
 * data: two properties mapping to the same column name, an empty
 * name, a primary key naming an unknown column, a vector without
 * dimensions, an enum with no values. Thrown by `table()` and the
 * column builders at declaration, which runs at module load — so the
 * mistake surfaces at boot, never at the first query.
 *
 * `columnName` is `null` for a table-level problem.
 */
export class SchemaDefinitionError extends DatabaseError
{
    public static override readonly displayName: string = "SchemaDefinitionError";

    public override readonly code = "database-schema-definition-invalid" as const;
    public readonly tableName: string;
    public readonly columnName: string | null;

    public constructor(
        problem: string,
        location: { readonly tableName: string; readonly columnName: string | null },
        options?: { cause?: unknown }
    )
    {
        super(
            `Invalid schema definition for table '${location.tableName}'` +
            `${location.columnName === null ? "" : `, column '${location.columnName}'`}: ${problem}`,
            options
        );
        this.name = "SchemaDefinitionError";
        this.tableName = location.tableName;
        this.columnName = location.columnName;
    }
}
