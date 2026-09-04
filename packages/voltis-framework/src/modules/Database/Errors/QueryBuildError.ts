import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A builder call cannot produce a valid statement — refused at BUILD
 * time, before any socket is touched: an empty `values()`, a `null`
 * element in an `in` list, a `distinctOn` that disagrees with the
 * ordering, a per-call option outside its domain, a lock on a
 * streamed query. The problem names the offending call or option,
 * never a bound value.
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
