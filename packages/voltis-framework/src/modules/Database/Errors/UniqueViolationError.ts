import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";

/**
 * The one `code` a `UniqueViolationError` carries — this class's
 * member of the `DatabaseQueryFailureCode` union. A value outside the
 * union would fail the override's assignability check, so the alias
 * cannot drift.
 */
type UniqueViolationCode = "database-unique-violation";

/**
 * SQLSTATE 23505 `unique_violation` — the statement would have stored
 * a value that a unique constraint or unique index already holds. The
 * name follows the Postgres condition under the external-standard
 * carve-out.
 *
 * `constraintName` is the violated constraint's name as the server
 * reports it — for a unique index, the index's name — or `null` when
 * the server's error names none. It is an identifier the schema
 * declared, never a value: the duplicate value appears only in the
 * server's DETAIL, which stays inside `cause` like every other
 * failure's. Comparing it with the declaration's constraint name
 * (`users_email_key`) is how an application turns a write that lost
 * the race to a duplicate into the same field error the `unique()`
 * validation rule reports.
 *
 * Subclasses `QueryExecutionError`, so existing
 * `instanceof QueryExecutionError` sites keep matching and the
 * redacted fields (`sqlState`, `sql`, `parameterCount`) carry
 * unchanged. Not retryable: re-running the statement meets the same
 * row.
 */
export class UniqueViolationError extends QueryExecutionError
{
    public static override readonly displayName: string = "UniqueViolationError";

    public override readonly code: UniqueViolationCode = "database-unique-violation";
    public readonly constraintName: string | null;

    public constructor(
        serverMessage: string,
        details: {
            readonly sqlState: string | null;
            readonly sql: string;
            readonly parameterCount: number;
            readonly constraintName: string | null;
        },
        options?: { cause?: unknown }
    )
    {
        super(serverMessage, details, options);
        this.name = "UniqueViolationError";
        this.constraintName = details.constraintName;
        // The family template with a condition-naming label — composed
        // through the base's shared composer so the redaction contract
        // cannot drift between the family's members.
        this.message = QueryExecutionError.composeFailureMessage("Database unique violation", serverMessage, details);
    }
}
