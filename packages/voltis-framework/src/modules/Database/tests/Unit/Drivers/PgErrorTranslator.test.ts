import { describe, expect, test } from "bun:test";

import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { LockNotAvailableError } from "@voltis/modules/Database/Errors/LockNotAvailableError";
import { PgErrorTranslator } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgErrorTranslator";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { StatementTimeoutError } from "@voltis/modules/Database/Errors/StatementTimeoutError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import { ErrorLogDetails } from "@voltis/modules/Logging/ErrorLogDetails";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { createWrittenTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

const translator = new PgErrorTranslator();

const TARGET = "postgres://voltis:***@localhost:5432/app_db";

const PROBE_STATEMENT: CompiledStatement = { text: "select probe", parameters: [] };

/** A duck-typed server/driver error carrying the given wire properties. */
function driverError(message: string, properties: Record<string, string> = {}): Error
{
    return Object.assign(new Error(message), properties);
}

function translateQuery(error: unknown, statement: CompiledStatement = PROBE_STATEMENT): unknown
{
    return translator.translateQueryFailure(error, statement, TARGET);
}

describe("PgErrorTranslator", () => {
    describe("translateConnectFailure", () => {
        test("wraps any Error as ConnectionFailedError with the message as detail and the original as cause", () => {
            const original = driverError("connection refused");
            const translated = translator.translateConnectFailure(original, TARGET);

            expect(translated).toBeInstanceOf(ConnectionFailedError);
            expect(translated.message).toBe(`Could not establish a database connection to ${TARGET} — connection refused.`);
            expect(translated.cause).toBe(original);
        });

        test("a bare string failure becomes the detail", () => {
            const translated = translator.translateConnectFailure("the socket vanished", TARGET);

            expect(translated.message).toContain("— the socket vanished.");
            expect(translated.cause).toBe("the socket vanished");
        });

        test("a detail-less failure (null, or an empty message) ends the message cleanly at the target", () => {
            expect(translator.translateConnectFailure(null, TARGET).message)
                .toBe(`Could not establish a database connection to ${TARGET}.`);
            expect(translator.translateConnectFailure(driverError(""), TARGET).message)
                .toBe(`Could not establish a database connection to ${TARGET}.`);
        });
    });

    describe("query-failure classification — errno-shaped network codes", () => {
        test.each([
            "ECONNREFUSED",
            "ECONNRESET",
            "ECONNABORTED",
            "ENOTFOUND",
            "EAI_AGAIN",
            "ETIMEDOUT",
            "EHOSTUNREACH",
            "ENETUNREACH",
            "EPIPE",
        ])("%s classifies as ConnectionLostError", (errnoCode) => {
            const original = driverError("socket-level failure", { code: errnoCode });
            const translated = translateQuery(original);

            expect(translated).toBeInstanceOf(ConnectionLostError);
            expect((translated as ConnectionLostError).cause).toBe(original);
        });

        test("EPIPE beside a severity still classifies by the errno set — five uppercase characters never masquerade as a SQLSTATE", () => {
            const translated = translateQuery(driverError("broken pipe", { code: "EPIPE", severity: "ERROR" }));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });
    });

    describe("query-failure classification — the FATAL/PANIC severity rule", () => {
        test("FATAL on a SQLSTATE outside every enumerated family still means the backend is closing this connection", () => {
            const translated = translateQuery(driverError("fatal internal failure", { code: "XX000", severity: "FATAL" }));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });

        test("PANIC classifies the same way", () => {
            const translated = translateQuery(driverError("panic", { code: "XX000", severity: "PANIC" }));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });

        test("the SAME SQLSTATE at plain ERROR severity stays a query failure — severity is the discriminator", () => {
            const translated = translateQuery(driverError("ordinary internal failure", { code: "XX000", severity: "ERROR" }));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as QueryExecutionError).sqlState).toBe("XX000");
        });

        test("a statement timeout (57014) arrives as plain ERROR and stays a query failure — typed StatementTimeoutError, a QueryExecutionError subclass, and the docblock's own boundary example", () => {
            // The typed identity is the point: a caller catching a
            // cancellation must be able to name the class rather than
            // compare a SQLSTATE string, so the rung is pinned by CLASS
            // and code, not by the state alone.
            const translated = translateQuery(driverError("canceling statement due to statement timeout", {
                code: "57014",
                severity: "ERROR",
            }));

            expect(translated).toBeInstanceOf(StatementTimeoutError);
            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as StatementTimeoutError).code).toBe("database-statement-timeout");
            expect((translated as QueryExecutionError).sqlState).toBe("57014");
            expect((translated as QueryExecutionError).message).toContain("canceling statement due to statement timeout");
        });

        test("a lock that could not be taken (55P03) is typed LockNotAvailableError, carrying the server's own message", () => {
            // Typed for IDENTITY, never for retry: nowait and
            // lock_timeout both land here, and neither is safe to
            // re-run on the caller's behalf.
            const translated = translateQuery(driverError("could not obtain lock on row in relation \"users\"", {
                code: "55P03",
                severity: "ERROR",
            }));

            expect(translated).toBeInstanceOf(LockNotAvailableError);
            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as LockNotAvailableError).code).toBe("database-lock-not-available");
            expect((translated as QueryExecutionError).sqlState).toBe("55P03");
            expect((translated as QueryExecutionError).message).toContain("could not obtain lock on row in relation \"users\"");
        });

        test.each([
            ["57014", "canceling statement due to statement timeout"],
            ["55P03", "could not obtain lock on row"],
            ["23505", "duplicate key value violates unique constraint \"users_email_key\""],
        ])("FATAL outranks the %s rung — a backend closing the connection is a loss whatever the state says", (sqlState, message) => {
            const translated = translateQuery(driverError(message, { code: sqlState, severity: "FATAL" }));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });

        test("a 55P03 with NO severity is not read as a SQLSTATE at all, so it stays an untyped query failure", () => {
            // A five-character code alone is ambiguous — a network errno
            // looks the same — and the evidence ladder will not promote
            // one to a SQLSTATE without the severity beside it. The safe
            // direction: a query failure that loses its typed identity,
            // never an errno mistaken for a lock refusal.
            const translated = translateQuery(driverError("could not obtain lock on row", { code: "55P03" }));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect(translated).not.toBeInstanceOf(LockNotAvailableError);
            expect((translated as QueryExecutionError).sqlState).toBeNull();
        });

        test("FATAL on a SQLSTATE outside the enumerated termination list is caught by severity alone", () => {
            // 53300 (too_many_connections) sits in neither the 08
            // class nor the enumerated family — only the severity rule
            // classifies it, which is exactly why that rule exists.
            const translated = translateQuery(driverError("too many connections", { code: "53300", severity: "FATAL" }));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });
    });

    describe("query-failure classification — connection SQLSTATEs, the locale-independent backstop", () => {
        test.each(["08000", "08003", "08006", "08P01"])(
            "class-08 SQLSTATE %s classifies as ConnectionLostError at any severity",
            (sqlState) => {
                const translated = translateQuery(driverError("connection exception", {
                    code: sqlState,
                    severity: "ERROR",
                }));

                expect(translated).toBeInstanceOf(ConnectionLostError);
            }
        );

        test.each(["57P01", "57P02", "57P03", "57P04", "57P05", "25P03"])(
            "termination SQLSTATE %s classifies even when the severity string is localised",
            (sqlState) => {
                // `severity` is the server's LOCALISED string: on a
                // non-English lc_messages the FATAL match misses, and
                // the enumerated SQLSTATEs — which never localise —
                // must carry the classification alone.
                const translated = translateQuery(driverError("terminating connection", {
                    code: sqlState,
                    severity: "SCHWERWIEGEND",
                }));

                expect(translated).toBeInstanceOf(ConnectionLostError);
            }
        );
    });

    describe("query-failure classification — a present code always terminates the ladder", () => {
        // Regression: the SQLSTATE branch used to fall through to the
        // message-phrase fallback when no connection family matched, so
        // a server error whose PRIMARY message contained a connection
        // phrase was misclassified as connection loss. For the 22xxx
        // input-syntax family the server quotes the offending BOUND
        // VALUE in that message — a request supplying "Connection
        // terminated" as a parameter destroyed the SQLSTATE and got a
        // healthy pooled connection evicted on every hit.

        test("a 22P02 whose message quotes 'Connection terminated' as the offending value stays a query failure — with its SQLSTATE intact", () => {
            const translated = translateQuery(driverError(
                'invalid input syntax for type integer: "Connection terminated"',
                { code: "22P02", severity: "ERROR" }
            ));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as QueryExecutionError).sqlState).toBe("22P02");
        });

        test("a non-connection SQLSTATE with 'is not queryable' in the message classifies by the code, not the phrase", () => {
            const translated = translateQuery(driverError(
                'value for domain note violates check constraint "is not queryable"',
                { code: "23514", severity: "ERROR" }
            ));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as QueryExecutionError).sqlState).toBe("23514");
        });

        test("an unrecognised code never reaches the phrase fallback — unknown evidence defaults to query failure", () => {
            // Not a known network errno, not a five-character SQLSTATE:
            // the ladder terminates without ever reading the message.
            const translated = translateQuery(driverError("Connection terminated by something odd", {
                code: "EWEIRDCODE",
            }));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as QueryExecutionError).sqlState).toBe(null);
        });
    });

    describe("query-failure classification — the typed class-40 rung", () => {
        test("40P01 constructs DeadlockDetectedError — typed identity on top of the QueryExecutionError family", () => {
            const original = driverError("deadlock detected", { code: "40P01", severity: "ERROR" });
            const translated = translateQuery(original, {
                text: "update accounts set balance = balance - $1 where id = $2",
                parameters: [10, 1],
            });

            expect(translated).toBeInstanceOf(DeadlockDetectedError);
            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as DeadlockDetectedError).code).toBe("database-deadlock-detected");
            expect((translated as DeadlockDetectedError).sqlState).toBe("40P01");
            expect((translated as DeadlockDetectedError).parameterCount).toBe(2);
            expect((translated as DeadlockDetectedError).message).toContain("Database deadlock detected");
            expect((translated as DeadlockDetectedError).cause).toBe(original);
        });

        test("40001 constructs SerializationFailureError with its condition-naming label", () => {
            const original = driverError(
                "could not serialize access due to read/write dependencies among transactions",
                { code: "40001", severity: "ERROR" }
            );
            const translated = translateQuery(original);

            expect(translated).toBeInstanceOf(SerializationFailureError);
            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as SerializationFailureError).code).toBe("database-serialization-failure");
            expect((translated as SerializationFailureError).message).toContain("Database serialisation failure");
        });

        test("40003 (statement_completion_unknown) stays a PLAIN QueryExecutionError — completion is unknown, so it must never gain a retryable identity", () => {
            const translated = translateQuery(driverError("statement completion unknown", {
                code: "40003",
                severity: "ERROR",
            }));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect(translated).not.toBeInstanceOf(DeadlockDetectedError);
            expect(translated).not.toBeInstanceOf(SerializationFailureError);
            expect((translated as QueryExecutionError).code).toBe("database-query-failed");
            expect((translated as QueryExecutionError).sqlState).toBe("40003");
        });

        test("FATAL severity outranks the class-40 rung — the ladder's connection classification still terminates first", () => {
            // The rung lives in the query-class arm; a backend-closing
            // failure must classify as connection loss whatever its
            // SQLSTATE says, or the pool would re-park a corpse.
            const translated = translateQuery(driverError("deadlock during shutdown", {
                code: "40P01",
                severity: "FATAL",
            }));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });

        test("a severity-less 40P01 is not a SQLSTATE and stays an untyped query failure — the severity gate guards the rung too", () => {
            const translated = translateQuery(driverError("deadlock detected", { code: "40P01" }));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect(translated).not.toBeInstanceOf(DeadlockDetectedError);
            expect((translated as QueryExecutionError).sqlState).toBe(null);
        });
    });

    describe("query-failure classification — the typed unique-violation rung", () => {
        const DUPLICATE_EMAIL_STATEMENT: CompiledStatement = {
            text: "insert into users (email) values ($1)",
            parameters: ["taken@example.com"],
        };

        test("23505 constructs UniqueViolationError, carrying the constraint the server names in its own field", () => {
            const original = driverError("duplicate key value violates unique constraint \"users_email_key\"", {
                code: "23505",
                severity: "ERROR",
                constraint: "users_email_key",
            });
            const translated = translateQuery(original, DUPLICATE_EMAIL_STATEMENT);

            expect(translated).toBeInstanceOf(UniqueViolationError);
            expect(translated).toBeInstanceOf(QueryExecutionError);

            const violation = translated as UniqueViolationError;

            expect(violation.code).toBe("database-unique-violation");
            expect(violation.sqlState).toBe("23505");
            expect(violation.constraintName).toBe("users_email_key");
            expect(violation.sql).toBe(DUPLICATE_EMAIL_STATEMENT.text);
            expect(violation.parameterCount).toBe(1);
            expect(violation.cause).toBe(original);
            expect(violation.message).toBe(
                "Database unique violation (SQLSTATE 23505): duplicate key value violates unique constraint \"users_email_key\" " +
                "— statement: insert into users (email) values ($1) — parameters: 1 (values withheld by Voltis)."
            );
        });

        test("a 23505 without the constraint field is still typed, with constraintName null", () => {
            const translated = translateQuery(driverError("duplicate key value violates unique constraint \"users_email_key\"", {
                code: "23505",
                severity: "ERROR",
            }));

            expect(translated).toBeInstanceOf(UniqueViolationError);
            expect((translated as UniqueViolationError).constraintName).toBeNull();
        });

        test("an empty or non-string constraint field reads as no constraint name, never as a name", () => {
            const emptyName = translateQuery(driverError("duplicate key", { code: "23505", severity: "ERROR", constraint: "" }));
            const numericName = translateQuery(Object.assign(new Error("duplicate key"), { code: "23505", severity: "ERROR", constraint: 42 }));

            expect((emptyName as UniqueViolationError).constraintName).toBeNull();
            expect((numericName as UniqueViolationError).constraintName).toBeNull();
        });

        test("the constraint name comes from the field, never from the message — which is localised, and may name something else", () => {
            const translated = translateQuery(driverError("doppelter Schlüsselwert verletzt Unique-Constraint \"message_named_key\"", {
                code: "23505",
                severity: "ERROR",
                constraint: "field_named_key",
            }));

            expect((translated as UniqueViolationError).constraintName).toBe("field_named_key");
        });

        test("23503, another integrity-constraint state, stays a plain QueryExecutionError", () => {
            const translated = translateQuery(driverError("insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\"", {
                code: "23503",
                severity: "ERROR",
                constraint: "posts_user_id_fkey",
            }));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect(translated).not.toBeInstanceOf(UniqueViolationError);
            expect((translated as QueryExecutionError).code).toBe("database-query-failed");
            expect((translated as QueryExecutionError).sqlState).toBe("23503");
        });
    });

    describe("query-failure classification — pg's code-less message shapes", () => {
        test("'Connection terminated' with no code classifies as connection loss", () => {
            const translated = translateQuery(driverError("Connection terminated unexpectedly"));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });

        test("'is not queryable' with no code classifies as connection loss — the dead-client message", () => {
            const translated = translateQuery(driverError("Client was closed and is not queryable"));

            expect(translated).toBeInstanceOf(ConnectionLostError);
        });

        test("any other code-less message stays a query failure carrying that message", () => {
            const translated = translateQuery(driverError("something application-shaped went wrong"));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as QueryExecutionError).message).toContain("something application-shaped went wrong");
        });
    });

    describe("the SQLSTATE severity gate", () => {
        test("a five-character code WITHOUT a severity is not a SQLSTATE — sqlState stays null, and no typed class is built from it", () => {
            // Only a genuine Postgres server error carries `severity`;
            // a bare five-character `code` could be anything.
            const translated = translateQuery(driverError("duplicate key", { code: "23505" }));

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect(translated).not.toBeInstanceOf(UniqueViolationError);
            expect((translated as QueryExecutionError).sqlState).toBe(null);
        });

        test("the same code WITH a severity is lifted as the SQLSTATE, and gains its typed class", () => {
            const translated = translateQuery(driverError("duplicate key", { code: "23505", severity: "ERROR" }));

            expect(translated).toBeInstanceOf(UniqueViolationError);
            expect((translated as QueryExecutionError).sqlState).toBe("23505");
        });

        test("codes that fail the five-character SQLSTATE shape stay null even beside a severity", () => {
            for (const malformedCode of ["2350", "23505X6", "23a05"])
            {
                const translated = translateQuery(driverError("odd code", {
                    code: malformedCode,
                    severity: "ERROR",
                }));

                expect(translated).toBeInstanceOf(QueryExecutionError);
                expect((translated as QueryExecutionError).sqlState).toBe(null);
            }
        });
    });

    describe("non-Error inputs never crash the translator", () => {
        test("a bare string becomes the server message", () => {
            const translated = translateQuery("boom as a string");

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect((translated as QueryExecutionError).message).toContain("boom as a string");
        });

        test("null, a number and a plain object all fall back to the no-message wording", () => {
            for (const opaqueFailure of [null, 42, {}])
            {
                const translated = translateQuery(opaqueFailure);

                expect(translated).toBeInstanceOf(QueryExecutionError);
                expect((translated as QueryExecutionError).message).toContain("the server reported no message");
                expect((translated as QueryExecutionError).cause).toBe(opaqueFailure);
            }
        });
    });

    describe("redaction and statement attribution", () => {
        test("query failures carry the SQL text and the parameter COUNT — a sentinel parameter value never appears", () => {
            const sentinelSecret = "SENTINEL-PARAMETER-SECRET";
            const statement: CompiledStatement = {
                text: "insert into users (token) values ($1)",
                parameters: [sentinelSecret],
            };

            const translated = translateQuery(
                driverError("insert or update on table \"users\" violates foreign key constraint \"users_team_id_fkey\"", {
                    code: "23503",
                    severity: "ERROR",
                }),
                statement
            ) as QueryExecutionError;

            expect(translated.sql).toBe("insert into users (token) values ($1)");
            expect(translated.parameterCount).toBe(1);
            expect(translated.message).not.toContain(sentinelSecret);
            expect(translated.message).toContain("(values withheld by Voltis)");
        });

        test("a unique violation never carries the duplicated value — the server puts it in DETAIL, which is never read", () => {
            // Postgres names the colliding value only in DETAIL
            // ("Key (email)=(…) already exists."); the primary message
            // and the constraint field name the constraint, never data.
            const sentinelValue = "SENTINEL-DUPLICATED-VALUE";

            const translated = translateQuery(
                driverError("duplicate key value violates unique constraint \"users_email_key\"", {
                    code: "23505",
                    severity: "ERROR",
                    detail: `Key (email)=(${sentinelValue}) already exists.`,
                    constraint: "users_email_key",
                }),
                { text: "insert into users (email) values ($1)", parameters: [sentinelValue] }
            ) as UniqueViolationError;

            expect(translated).toBeInstanceOf(UniqueViolationError);
            expect(translated.constraintName).toBe("users_email_key");

            // Every field the error surfaces; the raw driver error rides
            // `cause` for programmatic inspection only.
            for (const surfacedField of [translated.message, translated.constraintName, translated.sql, translated.sqlState, translated.code])
            {
                expect(String(surfacedField)).not.toContain(sentinelValue);
            }
        });

        test("the SERVER's primary message passes through verbatim — for the 22xxx family that includes the literal the server itself quotes", () => {
            // Documented pass-through, pinned so a change in what the
            // message carries is a deliberate decision, never drift:
            // Voltis appends no values, but Postgres quotes the
            // offending literal in the primary message for
            // input-syntax errors, and under the extended protocol
            // that literal is the bound parameter value. The docs and
            // both docblocks scope the redaction guarantee to what
            // Voltis ADDS for exactly this reason.
            const serverQuotedValue = 'invalid input syntax for type integer: "sk_live_SENTINEL"';

            const translated = translateQuery(
                driverError(serverQuotedValue, { code: "22P02", severity: "ERROR" }),
                { text: "select * from users where id = $1", parameters: ["sk_live_SENTINEL"] }
            ) as QueryExecutionError;

            expect(translated).toBeInstanceOf(QueryExecutionError);
            expect(translated.message).toContain(serverQuotedValue);
            expect(translated.message).toContain("(values withheld by Voltis)");
        });

        test("cause identity holds on every classification path", () => {
            const lostOriginal = driverError("gone", { code: "ECONNRESET" });
            const queryOriginal = driverError("bad", { code: "23503", severity: "ERROR" });

            expect((translateQuery(lostOriginal) as ConnectionLostError).cause).toBe(lostOriginal);
            expect((translateQuery(queryOriginal) as QueryExecutionError).cause).toBe(queryOriginal);
        });
    });

    describe("translateDeath", () => {
        test("wraps the socket failure as ConnectionLostError with detail and cause", () => {
            const original = driverError("server closed the connection unexpectedly");
            const translated = translator.translateDeath(original, TARGET);

            expect(translated).toBeInstanceOf(ConnectionLostError);
            expect(translated.message).toContain("server closed the connection unexpectedly");
            expect(translated.cause).toBe(original);
        });

        test("a detail-less death still names the lost target", () => {
            const translated = translator.translateDeath(null, TARGET);

            expect(translated.message).toBe(`The database connection to ${TARGET} was lost.`);
        });
    });

    describe("the driver error's log details", () => {
        // The driver error rides `cause`, and a log writes every error's
        // own properties unless it is limited: its DETAIL, HINT, WHERE and
        // internal query can repeat the values of the row a statement was
        // refused for, so the translator limits it to its codes.
        test("a logged unique violation writes the driver's SQLSTATE and severity, and none of the row's values", () => {
            const rowValue = "someone@example.com";
            const original = driverError("duplicate key value violates unique constraint \"users_email_key\"", {
                code: "23505",
                severity: "ERROR",
                constraint: "users_email_key",
                detail: `Key (email)=(${rowValue}) already exists.`,
                hint: `Try another value than ${rowValue}.`,
                where: `SQL function line 1 with ${rowValue}`,
                internalQuery: `insert into users values ('${rowValue}')`,
            });

            const line = new JsonFormatter().format(createWrittenTestLogRecord({ context: { error: translateQuery(original) } }));
            const logged = JSON.parse(line);

            expect(line).not.toContain(rowValue);
            expect(logged.context.error.cause.properties).toEqual({ code: "23505", severity: "ERROR" });
            expect(logged.context.error.properties).toMatchObject({ sqlState: "23505", parameterCount: 0 });
        });

        test("every translation limits the driver error it keeps as its cause", () => {
            const connectFailure = driverError("password authentication failed", { code: "28P01", detail: "x" });
            const queryFailure = driverError("bad", { code: "23503", severity: "ERROR", detail: "x" });
            const connectionShaped = driverError("gone", { code: "ECONNRESET", errno: "-54", syscall: "read", detail: "x" });
            const death = driverError("server closed the connection unexpectedly", { detail: "x" });

            translator.translateConnectFailure(connectFailure, TARGET);
            translateQuery(queryFailure);
            translateQuery(connectionShaped);
            translator.translateDeath(death, TARGET);

            for (const original of [connectFailure, queryFailure, connectionShaped, death])
            {
                expect(ErrorLogDetails.isLogged(original, "detail")).toBe(false);
                expect(ErrorLogDetails.isLogged(original, "code")).toBe(true);
            }

            expect(ErrorLogDetails.isLogged(connectionShaped, "errno")).toBe(true);
            expect(ErrorLogDetails.isLogged(connectionShaped, "syscall")).toBe(true);
        });
    });
});
