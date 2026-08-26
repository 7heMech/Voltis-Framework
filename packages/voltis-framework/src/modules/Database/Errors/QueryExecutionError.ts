import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * The server rejected or failed a statement — constraint violation,
 * syntax error, permission failure, statement timeout.
 *
 * `sqlState` carries the Postgres SQLSTATE (`"23505"` for a unique
 * violation, …) for programmatic handling; typed SQLSTATE subclasses
 * (`UniqueViolationError`, …) can be added non-breaking later because
 * the code is carried from day one.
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
 * inside `cause`, which the framework's log serialisation never
 * reads.
 */
export class QueryExecutionError extends DatabaseError
{
    public static override readonly displayName: string = "QueryExecutionError";

    public override readonly code = "database-query-failed" as const;
    public readonly sqlState: string | null;
    public readonly sql: string;
    public readonly parameterCount: number;

    public constructor(
        serverMessage: string,
        details: { readonly sqlState: string | null; readonly sql: string; readonly parameterCount: number },
        options?: { cause?: unknown }
    )
    {
        super(
            `Database query failed` +
            `${details.sqlState === null ? "" : ` (SQLSTATE ${details.sqlState})`}: ` +
            `${serverMessage} — statement: ${details.sql} — parameters: ` +
            `${details.parameterCount} (values withheld by Voltis).`,
            options
        );
        this.name = "QueryExecutionError";
        this.sqlState = details.sqlState;
        this.sql = details.sql;
        this.parameterCount = details.parameterCount;
    }
}
