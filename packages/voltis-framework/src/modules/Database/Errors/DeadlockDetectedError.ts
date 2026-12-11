import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";

/**
 * The one `code` a `DeadlockDetectedError` carries — this class's
 * member of the `DatabaseQueryFailureCode` union. A value outside the
 * union would fail the override's assignability check, so the alias
 * cannot drift.
 */
type DeadlockDetectedCode = "database-deadlock-detected";

/**
 * SQLSTATE 40P01 `deadlock_detected` — the server broke a lock cycle
 * by aborting this transaction as the victim. Retryable by design:
 * Postgres expects the victim to re-run, and the `retries`
 * transaction option does so automatically. The name follows the
 * Postgres condition under the external-standard carve-out.
 *
 * Subclasses `QueryExecutionError`, so existing
 * `instanceof QueryExecutionError` sites keep matching and the
 * redacted fields (`sqlState`, `sql`, `parameterCount`) carry
 * unchanged — this class adds identity, which is what the retry
 * policy dispatches on.
 */
export class DeadlockDetectedError extends QueryExecutionError
{
    public static override readonly displayName: string = "DeadlockDetectedError";

    public override readonly code: DeadlockDetectedCode = "database-deadlock-detected";

    public constructor(
        serverMessage: string,
        details: { readonly sqlState: string | null; readonly sql: string; readonly parameterCount: number },
        options?: { cause?: unknown }
    )
    {
        super(serverMessage, details, options);
        this.name = "DeadlockDetectedError";
        // The family template with a condition-naming label — composed
        // through the base's shared composer so the redaction contract
        // cannot drift between the family's members.
        this.message =
            QueryExecutionError.composeFailureMessage("Database deadlock detected", serverMessage, details) +
            " Safe to retry: a re-run of the whole transaction usually succeeds — the 'retries' " +
            "transaction option automates it.";
    }
}
