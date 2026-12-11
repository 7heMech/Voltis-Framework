import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * A single-value read — `scalar()`, a tagged query's `.value()`, or a
 * builder's `value(expression)` — ran against zero rows (or a row
 * with no columns). Throwing beats returning `null`, which a caller
 * would have to distinguish from a genuinely NULL column value.
 *
 * A query that may legitimately match nothing belongs on the
 * absence-typed read — `selectOne()` (`Row | null`) on a raw verb,
 * `first()` on a builder — so this error firing usually means the
 * call site chose the wrong verb for its cardinality.
 */
export class EmptyResultError extends DatabaseError
{
    public static override readonly displayName: string = "EmptyResultError";

    public override readonly code = "database-empty-result" as const;
    public readonly sql: string;

    public constructor(sql: string, options?: { cause?: unknown })
    {
        super(
            `The query was expected to produce at least one row but produced none ` +
            `— statement: ${sql}. Use selectOne() (Row | null) on a raw read, or first() ` +
            `on a builder, for reads that may legitimately match nothing.`,
            options
        );
        this.name = "EmptyResultError";
        this.sql = sql;
    }
}
