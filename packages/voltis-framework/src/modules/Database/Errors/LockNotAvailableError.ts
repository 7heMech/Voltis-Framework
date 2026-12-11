import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";

/**
 * The one `code` a `LockNotAvailableError` carries — this class's
 * member of the `DatabaseQueryFailureCode` union. A value outside the
 * union would fail the override's assignability check, so the alias
 * cannot drift.
 */
type LockNotAvailableCode = "database-lock-not-available";

/**
 * SQLSTATE 55P03 `lock_not_available` — a row lock could not be
 * taken: a `noWait` locking select found the row held by another
 * transaction, or a `lock_timeout` expired while waiting for it. The
 * two arrive with different PRIMARY messages from the server,
 * embedded verbatim, so the distinction rides the message and needs
 * no second class. The name follows the Postgres condition under the
 * external-standard carve-out.
 *
 * A query failure: the connection survives. Inside a transaction
 * block it aborts the transaction like any other error, and it is
 * NOT in the retryable class-40 family — whether to wait longer,
 * skip the row or give up is the caller's decision.
 *
 * Subclasses `QueryExecutionError`, so existing
 * `instanceof QueryExecutionError` sites keep matching and the
 * redacted fields (`sqlState`, `sql`, `parameterCount`) carry
 * unchanged — this class adds identity.
 */
export class LockNotAvailableError extends QueryExecutionError
{
    public static override readonly displayName: string = "LockNotAvailableError";

    public override readonly code: LockNotAvailableCode = "database-lock-not-available";

    public constructor(
        serverMessage: string,
        details: { readonly sqlState: string | null; readonly sql: string; readonly parameterCount: number },
        options?: { cause?: unknown }
    )
    {
        super(serverMessage, details, options);
        this.name = "LockNotAvailableError";
        // The family template with a condition-naming label — composed
        // through the base's shared composer so the redaction contract
        // cannot drift between the family's members.
        this.message =
            QueryExecutionError.composeFailureMessage("Database row lock not available", serverMessage, details) +
            " Another transaction holds the row: wait for it (drop noWait or raise lock_timeout), take " +
            "unlocked rows instead (skipLocked), or give up.";
    }
}
