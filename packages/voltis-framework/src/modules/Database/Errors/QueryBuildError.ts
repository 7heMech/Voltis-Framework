import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { DatabaseQueryBuildCode } from "#voltis/modules/Database/Types/DatabaseQueryBuildCode";

/**
 * A builder was asked for something it cannot compile, or that would
 * silently mislead. Most refusals fire before any socket is touched —
 * at the call (a per-call option outside its domain, a `null`
 * comparand or `in` element, an `undefined` value, an encrypted
 * column in a position ciphertext cannot honour, a `jsonb` operator
 * on a `json` column, a lock on a query that is then streamed), when
 * the statement compiles (an empty `values()`, a `distinctOn` that
 * disagrees with the ordering, an unresolved reference, more than the
 * 65,535 parameters one statement can bind), or as a walk
 * is planned (a nullable keyset ordering, a source with no primary
 * key, a join shape the walk cannot carry, an `explain` option the
 * statement cannot take). A few can only be judged once rows are
 * back and carry the same class: the row assembler's `__proto__`
 * backstop and a page's cursor being minted. The database validation
 * rules raise it too, when `.unique()` or `.exists()` is handed a
 * column or option it cannot check. The problem names the offending
 * call or option, never a bound value.
 */
export class QueryBuildError extends DatabaseError
{
    public static override readonly displayName: string = "QueryBuildError";

    // The family union rather than this class's own literal: a
    // `CursorDirectionError` IS a `QueryBuildError` and carries its
    // own code, so the base must admit it — while callers typed
    // against the codes keep `===` and `switch` narrowing.
    public override readonly code: DatabaseQueryBuildCode = "database-query-build-invalid";

    public constructor(problem: string, options?: { cause?: unknown })
    {
        super(`The query cannot be built: ${problem}`, options);
        this.name = "QueryBuildError";
    }
}
