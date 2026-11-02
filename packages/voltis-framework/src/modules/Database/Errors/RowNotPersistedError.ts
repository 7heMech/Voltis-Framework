import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * `persisted(row)` was called on an object the unit of work holds no
 * record of, and places at the repository's table or nowhere: a row
 * made with `make()` for the table before the commit that inserts it,
 * a row read with the query builder or outside any request scope, or
 * another object it places nowhere, such as an entity built in the
 * request and never staged. Only a row a request has loaded or
 * committed is known to hold every stored column — a generated key,
 * defaults — so for any other row the full stored row type would be a
 * lie. An object the unit of work places at another table — loaded,
 * staged, committed or deleted through a repository of it, or made for
 * it with `make()` — is refused before this, with `UntrackedRowError`
 * (`other-table`), and so are an aggregate root of the table
 * (`tracked-elsewhere`) and a value read off an object the ORM handed
 * out (`value-of-another-object`).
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
