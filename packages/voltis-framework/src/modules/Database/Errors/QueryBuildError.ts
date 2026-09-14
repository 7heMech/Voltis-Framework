import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A builder was asked for something it cannot compile, or that would
 * silently mislead. Most refusals fire before any socket is touched —
 * at the call (a per-call option outside its domain, a `null`
 * comparand or `in` element, an `undefined` value, an encrypted
 * column in a position ciphertext cannot honour, a `jsonb` operator
 * on a `json` column, a lock on a query that is then streamed), when
 * the statement compiles (an empty `values()`, a `distinctOn` that
 * disagrees with the ordering, an unresolved reference), or as a walk
 * is planned (a nullable keyset ordering, a source with no primary
 * key, a join shape the walk cannot carry, an `explain` option the
 * statement cannot take). A few can only be judged once rows are
 * back and carry the same class: the row assembler's `__proto__`
 * backstop and a page's cursor being minted. The problem names the
 * offending call or option, never a bound value.
 */
export class QueryBuildError extends DatabaseError
{
    public static override readonly displayName: string = "QueryBuildError";

    public override readonly code = "database-query-build-invalid" as const;

    public constructor(problem: string, options?: { cause?: unknown })
    {
        super(`The query cannot be built: ${problem}`, options);
        this.name = "QueryBuildError";
    }
}
