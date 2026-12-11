import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { DatabaseRecordNotFoundCode } from "#voltis/modules/Database/Types/DatabaseRecordNotFoundCode";

/**
 * `firstOrFail()` ran against zero rows. A mechanism error like the
 * rest of the family — the query found nothing. At the HTTP boundary
 * the framework's default handler answers it with a 404, with the
 * generic body an unmatched route gets, since this message carries the
 * statement text; a userland mapping of it, or of a subclass, runs
 * first (`{ exceptions: [RecordNotFoundError], handler }`).
 * `EmptyResultError` keeps its single-value meaning for `scalar()` /
 * `value()`.
 *
 * A read whose caller goes on without the row belongs on `first()`
 * (`Row | null`); `firstOrFail()` is for a row the work cannot do
 * without, such as the one an HTTP request names.
 */
export class RecordNotFoundError extends DatabaseError
{
    public static override readonly displayName: string = "RecordNotFoundError";

    // The family union rather than this class's own literal: an
    // `EntityNotFoundError` IS a `RecordNotFoundError` and carries its
    // own code, so the base must admit it — while callers typed
    // against the codes keep `===` and `switch` narrowing.
    public override readonly code: DatabaseRecordNotFoundCode = "database-record-not-found";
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
