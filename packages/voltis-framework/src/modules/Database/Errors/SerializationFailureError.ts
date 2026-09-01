import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";

/**
 * The one `code` a `SerializationFailureError` carries — this class's
 * member of the `DatabaseQueryFailureCode` union. A value outside the
 * union would fail the override's assignability check, so the alias
 * cannot drift.
 */
type SerializationFailureCode = "database-serialization-failure";

/**
 * SQLSTATE 40001 `serialization_failure` — under REPEATABLE READ or
 * SERIALIZABLE, committing this transaction would have broken
 * snapshot or serial-order guarantees, so the server aborted it (SSI
 * can raise it as late as COMMIT). Retryable by design: Postgres's
 * optimistic machinery expects the loser to re-run against a fresh
 * snapshot, and the `retries` transaction option does so
 * automatically. The American spelling follows the Postgres condition
 * name under the external-standard carve-out; prose stays British.
 *
 * Subclasses `QueryExecutionError`, so existing
 * `instanceof QueryExecutionError` sites keep matching and the
 * redacted fields (`sqlState`, `sql`, `parameterCount`) carry
 * unchanged — this class adds identity, which is what the retry
 * policy dispatches on.
 */
export class SerializationFailureError extends QueryExecutionError
{
    public static override readonly displayName: string = "SerializationFailureError";

    public override readonly code: SerializationFailureCode = "database-serialization-failure";

    public constructor(
        serverMessage: string,
        details: { readonly sqlState: string | null; readonly sql: string; readonly parameterCount: number },
        options?: { cause?: unknown }
    )
    {
        super(serverMessage, details, options);
        this.name = "SerializationFailureError";
        // The family template with a condition-naming label — composed
        // through the base's shared composer so the redaction contract
        // cannot drift between the family's members.
        this.message =
            QueryExecutionError.composeFailureMessage("Database serialisation failure", serverMessage, details) +
            " Safe to retry: a re-run against a fresh snapshot usually succeeds — the 'retries' " +
            "transaction option automates it.";
    }
}
