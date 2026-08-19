import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * The server rejected or failed a statement — constraint violation,
 * syntax error, permission failure, statement timeout.
 *
 * `sqlState` carries the Postgres SQLSTATE (`"23505"` for a unique
 * violation, …) for programmatic handling; typed SQLSTATE subclasses
 * (`UniqueViolationError`, …) are a later-phase addition and land
 * non-breaking because the code is carried from day one.
 *
 * Redaction: the message and the public fields carry the SQL
 * text and the parameter COUNT — never parameter values (they carry
 * PII, tokens, passwords). The original driver error rides in `cause`;
 * note Postgres server messages can themselves echo data in their
 * DETAIL field, which is why the translator passes only the primary
 * message here and the framework's log serialisation reads these
 * redacted fields, not `cause` internals.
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
            `${details.parameterCount} (values redacted).`,
            options
        );
        this.name = "QueryExecutionError";
        this.sqlState = details.sqlState;
        this.sql = details.sql;
        this.parameterCount = details.parameterCount;
    }
}
