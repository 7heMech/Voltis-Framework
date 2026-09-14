import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * `firstOrFail()` ran against zero rows. A mechanism error like the
 * rest of the family — the query found nothing — so mapping it to an
 * HTTP 404 is a userland handler decision
 * (`{ exceptions: [RecordNotFoundError], handler }`), never the
 * framework's. `EmptyResultError` keeps its single-value meaning for
 * `scalar()` / `value()`.
 *
 * A query that may legitimately match nothing belongs on `first()`
 * (`Row | null`) — this error firing usually means the call site
 * chose the wrong verb for its cardinality.
 */
export class RecordNotFoundError extends DatabaseError
{
    public static override readonly displayName: string = "RecordNotFoundError";

    public override readonly code = "database-record-not-found" as const;
    public readonly sql: string;

    public constructor(sql: string, options?: { cause?: unknown })
    {
        super(
            `The query was expected to find a record but matched none — statement: ${sql}. Use first() ` +
            `(Row | null) for reads that may legitimately match nothing.`,
            options
        );
        this.name = "RecordNotFoundError";
        this.sql = sql;
    }
}
