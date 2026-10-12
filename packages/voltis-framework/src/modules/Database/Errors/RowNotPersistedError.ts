import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * `persisted(row)` was called on a row made with `make()` before the
 * commit that inserts it. Its database-filled columns — a generated
 * key, defaults — do not exist until then, so the full stored row type
 * would be a lie.
 */
export class RowNotPersistedError extends DatabaseError
{
    public static override readonly displayName: string = "RowNotPersistedError";

    public override readonly code = "database-row-not-persisted" as const;
    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `persisted() was called on a row of table '${tableName}' that has not been committed yet: its ` +
            `database-filled columns do not exist until the commit that inserts it. Call commit() first, then ` +
            `persisted(row).`,
            options
        );
        this.name = "RowNotPersistedError";
        this.tableName = tableName;
    }
}
