import { ConnectionFailedError } from "#voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { DeadlockDetectedError } from "#voltis/modules/Database/Errors/DeadlockDetectedError";
import { LockNotAvailableError } from "#voltis/modules/Database/Errors/LockNotAvailableError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import { StatementTimeoutError } from "#voltis/modules/Database/Errors/StatementTimeoutError";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";

/**
 * Translates every failure the pg library can produce into the
 * module's error taxonomy, with the original error always attached as
 * `cause`. It deliberately DUCK-TYPES the incoming errors (reading
 * `code` / `severity` / `message` off `unknown`) so no pg type
 * appears in any signature — pg stays contained in the adapter.
 *
 * Classification is an EVIDENCE LADDER, and a present `code` always
 * terminates it — the message is only ever consulted for errors that
 * carry no code at all:
 *   - errno-shaped network codes (`ECONNREFUSED`, `EPIPE`, …) are
 *     connection failures outright;
 *   - server errors carry a five-character SQLSTATE in `code`
 *     alongside a `severity` (the severity check keeps errno strings
 *     like `EPIPE`, which also happen to be five characters, out) and
 *     classify by SQLSTATE family ALONE: FATAL / PANIC severity,
 *     class 08, and the enumerated termination codes (57P01–57P05,
 *     25P03) are connection failures; every other SQLSTATE is a query
 *     failure — its message plays no part, because for input-syntax
 *     errors the server quotes the offending BOUND VALUE in the
 *     primary message, and a value must never steer classification
 *     (a request supplying "Connection terminated" as a parameter
 *     would otherwise get a healthy connection evicted);
 *   - a code this translator does not recognise is a query failure —
 *     a genuine socket loss also announces itself through the
 *     client's death events, which the pool heals on independently;
 *   - only CODE-LESS errors reach the message fallback: pg reports
 *     socket loss mid-query ("Connection terminated…") and use of an
 *     already-dead client ("…is not queryable") as plain Errors whose
 *     message is the only identifier.
 *
 * Redaction: Voltis adds the statement text and the parameter COUNT —
 * never parameter values. The Postgres PRIMARY message is embedded
 * verbatim, and for input-syntax errors (`22P02`, `22003`, …) the
 * server itself quotes the offending literal in that message — under
 * the extended protocol that literal IS a bound parameter value.
 * Consumers needing fully value-free handling branch on `sqlState`,
 * never on message text. DETAIL and HINT (where constraint values
 * echo) stay inside `cause` and are never embedded.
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
        PgErrorTranslator.limitDriverErrorLogDetails(error);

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
        PgErrorTranslator.limitDriverErrorLogDetails(error);

        if (PgErrorTranslator.isConnectionShapedFailure(error))
        {
            return new ConnectionLostError(
                targetDescription,
                PgErrorTranslator.readFailureDetail(error),
                { cause: error }
            );
        }

        const serverMessage = PgErrorTranslator.readFailureDetail(error) ?? "the server reported no message";
        const failureDetails = {
            sqlState: PgErrorTranslator.readSqlState(error),
            sql: statement.text,
            parameterCount: statement.parameters.length,
        };

        // The retryable class-40 pair, the two timeout conditions and a
        // unique violation get their typed identity here — one terminal
        // rung each on the SQLSTATE alone, consistent with the evidence
        // ladder (message text never steers). `40003`
        // (statement_completion_unknown) stays deliberately untyped:
        // completion is UNKNOWN, so re-running it is never safe.
        // `57014`, `55P03` and `23505` are typed for identity only —
        // none is retryable by policy.
        if (failureDetails.sqlState === "40P01")
        {
            return new DeadlockDetectedError(serverMessage, failureDetails, { cause: error });
        }

        if (failureDetails.sqlState === "40001")
        {
            return new SerializationFailureError(serverMessage, failureDetails, { cause: error });
        }

        if (failureDetails.sqlState === "57014")
        {
            return new StatementTimeoutError(serverMessage, failureDetails, { cause: error });
        }

        if (failureDetails.sqlState === "55P03")
        {
            return new LockNotAvailableError(serverMessage, failureDetails, { cause: error });
        }

        // The constraint's name comes from the server error's own field,
        // never from the (localised) message text. It is an identifier
        // the schema declared; the duplicate value appears only in
        // DETAIL, which stays inside `cause`.
        if (failureDetails.sqlState === "23505")
        {
            return new UniqueViolationError(
                serverMessage,
                { ...failureDetails, constraintName: PgErrorTranslator.readStringProperty(error, "constraint") },
                { cause: error }
            );
        }

        return new QueryExecutionError(serverMessage, failureDetails, { cause: error });
    }

    public translateDeath(error: unknown, targetDescription: string): ConnectionLostError
    {
        PgErrorTranslator.limitDriverErrorLogDetails(error);

        return new ConnectionLostError(
            targetDescription,
            PgErrorTranslator.readFailureDetail(error),
            { cause: error }
        );
    }

    /**
     * Limits the driver's error, which the framework's error keeps as its
     * `cause`, to the log details that name what failed: its SQLSTATE or
     * socket code, its severity and the system call. Its other fields
     * (`detail`, `hint`, `where`, `internalQuery`) can repeat the values of
     * the row a statement was refused for, and a log never writes them.
     */
    private static limitDriverErrorLogDetails(error: unknown): void
    {
        if (error instanceof Error)
        {
            ErrorLogDetails.limitTo(error, ["code", "errno", "syscall", "severity"]);
        }
    }

    /**
     * The evidence ladder. Each rung is TERMINAL: an error that
     * carries a code is classified entirely by that code, and only a
     * code-less error is ever judged by its message — a server
     * message can quote a bound parameter VALUE (the `22P02` family
     * puts the offending literal in the primary message), so message
     * text must never steer classification once stronger evidence
     * exists.
     */
    private static isConnectionShapedFailure(error: unknown): boolean
    {
        const errorCode = PgErrorTranslator.readCode(error);

        if (errorCode === null)
        {
            return PgErrorTranslator.hasCodelessSocketLossMessage(error);
        }

        if (PgErrorTranslator.CONNECTION_ERRNO_CODES.has(errorCode))
        {
            return true;
        }

        const sqlState = PgErrorTranslator.readSqlState(error);

        if (sqlState !== null)
        {
            return PgErrorTranslator.isConnectionSqlState(sqlState, error);
        }

        // A code this translator does not recognise — not a known
        // network errno, not a server SQLSTATE. Classify as a query
        // failure: misreading a genuine loss this way self-heals (the
        // client's death events mark the connection dead and the pool
        // destroys it at the next boundary), whereas misreading a
        // query failure as a loss evicts a healthy connection.
        return false;
    }

    /**
     * A server error classifies by its SQLSTATE family alone. FATAL /
     * PANIC always means the backend is closing this connection — it
     * catches terminations the enumerated family cannot (e.g.
     * hot-standby recovery conflicts). The SQLSTATE checks stay as
     * the locale-independent backstop, because `severity` is the
     * server's LOCALISED string and can miss on a non-English
     * `lc_messages`, while SQLSTATEs never localise.
     */
    private static isConnectionSqlState(sqlState: string, error: unknown): boolean
    {
        const severity = PgErrorTranslator.readStringProperty(error, "severity");

        if (severity === "FATAL" || severity === "PANIC")
        {
            return true;
        }

        if (sqlState.startsWith("08"))
        {
            return true;
        }

        return PgErrorTranslator.CONNECTION_SQLSTATE_FAMILY.has(sqlState);
    }

    /**
     * The message fallback, reachable only with no code at all: pg
     * reports socket loss mid-query ("Connection terminated…") and
     * any use of an already-dead client ("…is not queryable") as
     * plain Errors with no code — only the message identifies them.
     */
    private static hasCodelessSocketLossMessage(error: unknown): boolean
    {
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
