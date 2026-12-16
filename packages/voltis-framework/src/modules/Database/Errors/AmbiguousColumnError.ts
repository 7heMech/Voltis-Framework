import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * A single-value read (`scalar()`, or a tagged query's `.value()`)
 * promised the projection's first column, but that column's name
 * recurs later in the projection — and duplicate names collapse to
 * ONE key per row object (last occurrence wins), so the first
 * column's cell is unrecoverable by the time the driver has
 * materialised the row. Answering with the surviving cell would
 * silently deliver the WRONG column; refusing is the honest outcome.
 *
 * Row reads (`select()`, `selectOne()`, awaiting a tagged handle)
 * deliberately carry no such guard — `select a.*, b.*` is everyday
 * join SQL, harmless when the caller reads distinct keys. Only the
 * single-value promise is unkeepable under a duplicated first name.
 */
export class AmbiguousColumnError extends DatabaseError
{
    public static override readonly displayName: string = "AmbiguousColumnError";

    public override readonly code = "database-ambiguous-column" as const;
    public readonly columnName: string;
    public readonly sql: string;

    public constructor(columnName: string, sql: string, options?: { cause?: unknown })
    {
        super(
            `A single-value read promises the first column, but its name '${columnName}' ` +
            `recurs in the projection and duplicate names collapse to one key per row — ` +
            `the first column's cell is unrecoverable — statement: ${sql}. Alias the ` +
            `columns distinctly (e.g. 'a.id as author_id, b.id as book_id').`,
            options
        );
        this.name = "AmbiguousColumnError";
        this.columnName = columnName;
        this.sql = sql;
    }
}
