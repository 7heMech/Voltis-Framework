import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";

/**
 * The one `code` a `StatementTimeoutError` carries — this class's
 * member of the `DatabaseQueryFailureCode` union. A value outside the
 * union would fail the override's assignability check, so the alias
 * cannot drift.
 */
type StatementTimeoutCode = "database-statement-timeout";

/**
 * SQLSTATE 57014 `query_canceled` — the server cancelled the statement.
 * The everyday cause is an expired `statement_timeout` (the session's
 * `statementTimeoutMs`, or a transaction's own override of it); an
 * explicit cancellation of the backend reports the same code. A query
 * failure, never a lost connection: the session survives and the next
 * statement runs normally. The name follows the setting that fires it
 * under the external-standard carve-out.
 *
 * Subclasses `QueryExecutionError`, so existing
 * `instanceof QueryExecutionError` sites keep matching and the
 * redacted fields (`sqlState`, `sql`, `parameterCount`) carry
 * unchanged — this class adds identity, so a caller can treat a
 * timeout differently from a constraint violation without reading
 * message text. Not retryable by policy: whether a cancelled
 * statement is worth re-running is the caller's decision.
 */
export class StatementTimeoutError extends QueryExecutionError
{
    public static override readonly displayName: string = "StatementTimeoutError";

    public override readonly code: StatementTimeoutCode = "database-statement-timeout";

    public constructor(
        serverMessage: string,
        details: { readonly sqlState: string | null; readonly sql: string; readonly parameterCount: number },
        options?: { cause?: unknown }
    )
    {
        super(serverMessage, details, options);
        this.name = "StatementTimeoutError";
        // The family template with a condition-naming label — composed
        // through the base's shared composer so the redaction contract
        // cannot drift between the family's members.
        this.message =
            QueryExecutionError.composeFailureMessage("Database statement timed out", serverMessage, details) +
            " The server cancelled the statement at its timeout and the connection survives — raise the " +
            "timeout for legitimately long work, or make the statement cheaper.";
    }
}
