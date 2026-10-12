import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * `persisted(row)` was called on a row the unit of work holds no record
 * of: one made with `make()` before the commit that inserts it, or one
 * read with the query builder or outside any request scope. Only a row
 * a request has loaded or committed is known to hold every stored
 * column — a generated key, defaults — so for any other row the full
 * stored row type would be a lie.
 */
export class RowNotPersistedError extends DatabaseError
{
    public static override readonly displayName: string = "RowNotPersistedError";

    public override readonly code = "database-row-not-persisted" as const;
    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `persisted() was called on a row of table '${tableName}' that the unit of work holds no record ` +
            `of, so its stored columns are not known: a row made with make() before the commit that inserts ` +
            `it, or one read with the query builder or outside any request scope. Call commit() first, then ` +
            `persisted(row).`,
            options
        );
        this.name = "RowNotPersistedError";
        this.tableName = tableName;
    }
}
