import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";

/**
 * Translates every failure the pg library can produce into the
 * module's error taxonomy, with the original error always attached as
 * `cause`. It deliberately DUCK-TYPES the incoming errors (reading
 * `code` / `severity` / `message` off `unknown`) so no pg type
 * appears in any signature — pg stays contained in the adapter.
 *
 * Classification:
 *   - server errors carry a five-character SQLSTATE in `code`
 *     alongside a `severity` (the severity check keeps errno strings
 *     like `EPIPE`, which also happen to be five characters, out);
 *   - any server error stamped FATAL or PANIC is a connection
 *     failure: in the Postgres protocol those severities always mean
 *     the backend is closing this connection. `57014`
 *     (statement timeout) arrives as plain ERROR and stays a query
 *     failure;
 *   - SQLSTATE class 08 (connection exceptions) and the enumerated
 *     termination codes (57P01–57P05, 25P03) are connection failures
 *     too — kept alongside the severity rule because `severity` is
 *     the server's LOCALISED string and can miss on a non-English
 *     `lc_messages`, while SQLSTATEs never localise;
 *   - errno-shaped network codes and pg's "Connection terminated" /
 *     "is not queryable" messages are connection failures with no
 *     SQLSTATE at all.
 *
 * Redaction: query failures carry the statement text and the
 * parameter COUNT — never parameter values. The Postgres primary
 * message is safe to include (values echo only in the DETAIL field,
 * which is deliberately left inside `cause`).
 */
export class PgErrorTranslator
{
    private static readonly SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

    private static readonly CONNECTION_ERRNO_CODES: ReadonlySet<string> = new Set([
        "ECONNREFUSED",
        "ECONNRESET",
        "ECONNABORTED",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ETIMEDOUT",
        "EHOSTUNREACH",
        "ENETUNREACH",
        "EPIPE",
    ]);

    private static readonly CONNECTION_SQLSTATE_FAMILY: ReadonlySet<string> = new Set([
        "57P01", // admin_shutdown — pg_terminate_backend, server stop
        "57P02", // crash_shutdown
        "57P03", // cannot_connect_now
        "57P04", // database_dropped
        "57P05", // idle_session_timeout — the server closed an idle session
        "25P03", // idle_in_transaction_session_timeout — terminates the connection
    ]);

    public translateConnectFailure(error: unknown, targetDescription: string): ConnectionFailedError
    {
        return new ConnectionFailedError(
            targetDescription,
            PgErrorTranslator.readFailureDetail(error),
            { cause: error }
        );
    }

    public translateQueryFailure(
        error: unknown,
        statement: CompiledStatement,
        targetDescription: string
    ): QueryExecutionError | ConnectionLostError
    {
        if (PgErrorTranslator.isConnectionShapedFailure(error))
        {
            return new ConnectionLostError(
                targetDescription,
                PgErrorTranslator.readFailureDetail(error),
                { cause: error }
            );
        }

        return new QueryExecutionError(
            PgErrorTranslator.readFailureDetail(error) ?? "the server reported no message",
            {
                sqlState: PgErrorTranslator.readSqlState(error),
                sql: statement.text,
                parameterCount: statement.parameters.length,
            },
            { cause: error }
        );
    }

    public translateDeath(error: unknown, targetDescription: string): ConnectionLostError
    {
        return new ConnectionLostError(
            targetDescription,
            PgErrorTranslator.readFailureDetail(error),
            { cause: error }
        );
    }

    private static isConnectionShapedFailure(error: unknown): boolean
    {
        const errorCode = PgErrorTranslator.readCode(error);

        if (errorCode !== null)
        {
            if (PgErrorTranslator.CONNECTION_ERRNO_CODES.has(errorCode))
            {
                return true;
            }

            const sqlState = PgErrorTranslator.readSqlState(error);

            if (sqlState !== null)
            {
                // The protocol-level rule: FATAL / PANIC always means the
                // backend is closing this connection — it catches
                // terminations the enumerated family cannot (e.g.
                // hot-standby recovery conflicts). The SQLSTATE checks
                // below stay as the locale-independent backstop.
                const severity = PgErrorTranslator.readStringProperty(error, "severity");

                if (severity === "FATAL" || severity === "PANIC")
                {
                    return true;
                }

                if (sqlState.startsWith("08"))
                {
                    return true;
                }

                if (PgErrorTranslator.CONNECTION_SQLSTATE_FAMILY.has(sqlState))
                {
                    return true;
                }
            }
        }

        // pg reports socket loss mid-query ("Connection terminated…")
        // and any use of an already-dead client ("…is not queryable")
        // as plain Errors with no code — only the message identifies
        // them.
        const failureDetail = PgErrorTranslator.readFailureDetail(error);

        if (failureDetail === null)
        {
            return false;
        }

        return failureDetail.includes("Connection terminated") || failureDetail.includes("is not queryable");
    }

    /**
     * A five-character `code` counts as a SQLSTATE only alongside a
     * `severity` — the marker of a genuine Postgres server error.
     */
    private static readSqlState(error: unknown): string | null
    {
        const errorCode = PgErrorTranslator.readCode(error);

        if (errorCode === null || PgErrorTranslator.SQLSTATE_PATTERN.test(errorCode) === false)
        {
            return null;
        }

        const severity = PgErrorTranslator.readStringProperty(error, "severity");

        return severity === null ? null : errorCode;
    }

    private static readCode(error: unknown): string | null
    {
        return PgErrorTranslator.readStringProperty(error, "code");
    }

    private static readFailureDetail(error: unknown): string | null
    {
        if (error instanceof Error && error.message.length > 0)
        {
            return error.message;
        }

        if (typeof error === "string" && error.length > 0)
        {
            return error;
        }

        return null;
    }

    private static readStringProperty(error: unknown, propertyName: string): string | null
    {
        if (typeof error !== "object" || error === null)
        {
            return null;
        }

        const propertyValue = (error as Record<string, unknown>)[propertyName];

        return typeof propertyValue === "string" && propertyValue.length > 0 ? propertyValue : null;
    }
}
