import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { DatabaseQueryFailureCode } from "@voltis/modules/Database/Types/DatabaseQueryFailureCode";

/**
 * The server rejected or failed a statement — constraint violation,
 * syntax error, permission failure, statement timeout.
 *
 * `sqlState` carries the Postgres SQLSTATE (`"23503"` for a foreign-key
 * violation, …) for programmatic handling. The conditions with a
 * handling of their own arrive as typed subclasses carrying the same
 * fields — the retryable class-40 pair, the statement timeout, lock
 * contention and a unique violation (`UniqueViolationError`).
 *
 * Redaction: what VOLTIS adds to the message and the public fields is
 * the SQL text and the parameter COUNT — never parameter values (they
 * carry PII, tokens, passwords). The server's PRIMARY message is
 * embedded verbatim, and it is not always value-free: for
 * input-syntax errors (`22P02`, `22003`, …) the server quotes the
 * offending literal in that message, and under the extended protocol
 * that literal IS a bound parameter value. Treat the message as
 * diagnostics and branch on `sqlState` for handling that must stay
 * value-free. DETAIL and HINT (where constraint values echo) stay
 * inside `cause`, the driver's error, whose log details are limited
 * to its codes, so a log never writes them.
 */
export class QueryExecutionError extends DatabaseError
{
    public static override readonly displayName: string = "QueryExecutionError";

    // Declared as the closed union, not `string`: a subclass IS a
    // QueryExecutionError, so the base's type must admit every typed
    // subclass's literal — while callers typed against the codes keep
    // `===` and `switch` narrowing.
    public override readonly code: DatabaseQueryFailureCode = "database-query-failed";
    public readonly sqlState: string | null;
    public readonly sql: string;
    public readonly parameterCount: number;

    public constructor(
        serverMessage: string,
        details: { readonly sqlState: string | null; readonly sql: string; readonly parameterCount: number },
        options?: { cause?: unknown }
    )
    {
        super(QueryExecutionError.composeFailureMessage("Database query failed", serverMessage, details), options);
        this.name = "QueryExecutionError";
        this.sqlState = details.sqlState;
        this.sql = details.sql;
        this.parameterCount = details.parameterCount;
    }

    /**
     * The family message template, shared with the typed SQLSTATE
     * subclasses so a condition-naming label can never drift from the
     * redaction contract — statement text plus parameter COUNT, and
     * the "(values withheld by Voltis)" conduct claim.
     */
    protected static composeFailureMessage(
        failureLabel: string,
        serverMessage: string,
        details: { readonly sqlState: string | null; readonly sql: string; readonly parameterCount: number }
    ): string
    {
        return failureLabel +
            `${details.sqlState === null ? "" : ` (SQLSTATE ${details.sqlState})`}: ` +
            `${serverMessage} — statement: ${details.sql} — parameters: ` +
            `${details.parameterCount} (values withheld by Voltis).`;
    }
}
