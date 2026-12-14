import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { AfterCommitHookError } from "#voltis/modules/Database/Errors/AfterCommitHookError";
import { AmbiguousColumnError } from "#voltis/modules/Database/Errors/AmbiguousColumnError";
import { ColumnDecryptionError } from "#voltis/modules/Database/Errors/ColumnDecryptionError";
import { ConnectionAcquireTimeoutError } from "#voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
import { ConnectionFailedError } from "#voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { CursorDirectionError } from "#voltis/modules/Database/Errors/CursorDirectionError";
import { LockStrength } from "#voltis/modules/Database/Types/LockStrength";
import { CommitInReadOnlyTransactionError } from "#voltis/modules/Database/Errors/CommitInReadOnlyTransactionError";
import { CommitIntegrityError } from "#voltis/modules/Database/Errors/CommitIntegrityError";
import { CommitSpansConnectionsError } from "#voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { CrossRequestEntityError } from "#voltis/modules/Database/Errors/CrossRequestEntityError";
import { EntityNotFoundError } from "#voltis/modules/Database/Errors/EntityNotFoundError";
import { ImmutableColumnChangedError } from "#voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { ManualTransactionOpenError } from "#voltis/modules/Database/Errors/ManualTransactionOpenError";
import { NoCreationSchemaError } from "#voltis/modules/Database/Errors/NoCreationSchemaError";
import { SearchPathSchemaMissingError } from "#voltis/modules/Database/Errors/SearchPathSchemaMissingError";
import { RelationIntegrityError } from "#voltis/modules/Database/Errors/RelationIntegrityError";
import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { RequestOwnedObjectError } from "#voltis/modules/Database/Errors/RequestOwnedObjectError";
import { RowNotPersistedError } from "#voltis/modules/Database/Errors/RowNotPersistedError";
import { StagedWritesPendingError } from "#voltis/modules/Database/Errors/StagedWritesPendingError";
import { StaleEntityError } from "#voltis/modules/Database/Errors/StaleEntityError";
import { UncopyableEntityError } from "#voltis/modules/Database/Errors/UncopyableEntityError";
import { UnitOfWorkUnavailableError } from "#voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { UntrackedRowError } from "#voltis/modules/Database/Errors/UntrackedRowError";
import { UpsertRaceError } from "#voltis/modules/Database/Errors/UpsertRaceError";
import { WriteOrderCycleError } from "#voltis/modules/Database/Errors/WriteOrderCycleError";
import { DatabaseBootCheckFailedError } from "#voltis/modules/Database/Errors/DatabaseBootCheckFailedError";
import { DatabaseConfigInvalidError } from "#voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { DatabaseConfigMissingError } from "#voltis/modules/Database/Errors/DatabaseConfigMissingError";
import { DatabaseEnvInvalidError } from "#voltis/modules/Database/Errors/DatabaseEnvInvalidError";
import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { DatabaseNotConfiguredError } from "#voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { DeadlockDetectedError } from "#voltis/modules/Database/Errors/DeadlockDetectedError";
import { EmptyResultError } from "#voltis/modules/Database/Errors/EmptyResultError";
import { DatabaseClosedError } from "#voltis/modules/Database/Errors/DatabaseClosedError";
import { InvalidCursorError } from "#voltis/modules/Database/Errors/InvalidCursorError";
import { LockNotAvailableError } from "#voltis/modules/Database/Errors/LockNotAvailableError";
import { LockOutsideTransactionError } from "#voltis/modules/Database/Errors/LockOutsideTransactionError";
import { PoolClosedError } from "#voltis/modules/Database/Errors/PoolClosedError";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import type { DatabaseQueryBuildCode } from "#voltis/modules/Database/Types/DatabaseQueryBuildCode";
import type { DatabaseQueryFailureCode } from "#voltis/modules/Database/Types/DatabaseQueryFailureCode";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import { StatementTimeoutError } from "#voltis/modules/Database/Errors/StatementTimeoutError";
import { StreamIdleTimeoutError } from "#voltis/modules/Database/Errors/StreamIdleTimeoutError";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionOptionsInvalidError } from "#voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { TransactionStreamOpenError } from "#voltis/modules/Database/Errors/TransactionStreamOpenError";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { UnknownConnectionError } from "#voltis/modules/Database/Errors/UnknownConnectionError";
import { UnrepresentableNumericValueError } from "#voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import { UnrepresentableTemporalValueError } from "#voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
import { UnrestrictedWriteError } from "#voltis/modules/Database/Errors/UnrestrictedWriteError";
import type { PoolStats } from "#voltis/modules/Database/Types/PoolStats";

const REDACTED_TARGET = "postgres://voltis:***@localhost:5432/voltis_dev";

const SNAPSHOT_STATS: PoolStats = {
    size: 0,
    idle: 0,
    inUse: 0,
    checkingOut: 0,
    creating: 0,
    waiting: 1,
    acquiredTotal: 0,
    createdTotal: 0,
    evictedTotal: 0,
};

/**
 * One row per concrete error class: how to construct a representative
 * instance (with a cause), the class reference for the static
 * contract, and the exact machine code it must advertise. The
 * table-driven blocks below run every family-wide invariant over this
 * list, so a new error class added without a row here is caught by
 * the completeness check at the bottom.
 */
type ErrorCatalogueEntry = {
    readonly className: string;
    readonly errorClass: { readonly displayName: string };
    readonly expectedCode: string;
    readonly construct: (options?: { cause?: unknown }) => DatabaseError;
};

const ERROR_CATALOGUE: readonly ErrorCatalogueEntry[] = [
    {
        className: "AmbiguousColumnError",
        errorClass: AmbiguousColumnError,
        expectedCode: "database-ambiguous-column",
        construct: (options) =>
            new AmbiguousColumnError("id", "select a.id, b.id from authors a join books b on b.author_id = a.id", options),
    },
    {
        className: "ColumnDecryptionError",
        errorClass: ColumnDecryptionError,
        expectedCode: "database-column-decryption-failed",
        construct: (options) => new ColumnDecryptionError("patients.journal", options),
    },
    {
        className: "CommitIntegrityError",
        errorClass: CommitIntegrityError,
        expectedCode: "database-commit-integrity",
        construct: (options) =>
            new CommitIntegrityError("orders", "expected 2 rows back from the INSERT, received 1", true, options),
    },
    {
        className: "CommitSpansConnectionsError",
        errorClass: CommitSpansConnectionsError,
        expectedCode: "database-commit-spans-connections",
        construct: (options) =>
            new CommitSpansConnectionsError({ reason: "staged-writes", connectionNames: ["primary", "analytics"] }, options),
    },
    {
        className: "CommitInReadOnlyTransactionError",
        errorClass: CommitInReadOnlyTransactionError,
        expectedCode: "database-commit-in-read-only-transaction",
        construct: (options) => new CommitInReadOnlyTransactionError("primary", ConnectionSide.Read, options),
    },
    {
        className: "ConnectionAcquireTimeoutError",
        errorClass: ConnectionAcquireTimeoutError,
        expectedCode: "database-acquire-timeout",
        construct: (options) =>
            new ConnectionAcquireTimeoutError("primary", ConnectionSide.Write, 10_000, SNAPSHOT_STATS, 1, options),
    },
    {
        className: "ConnectionFailedError",
        errorClass: ConnectionFailedError,
        expectedCode: "database-connection-failed",
        construct: (options) => new ConnectionFailedError(REDACTED_TARGET, "connection refused", options),
    },
    {
        className: "ConnectionLostError",
        errorClass: ConnectionLostError,
        expectedCode: "database-connection-lost",
        construct: (options) => new ConnectionLostError(REDACTED_TARGET, "terminated", options),
    },
    {
        className: "CrossRequestEntityError",
        errorClass: CrossRequestEntityError,
        expectedCode: "database-cross-request-entity",
        construct: (options) => new CrossRequestEntityError("orders", "Order", options),
    },
    {
        className: "CursorDirectionError",
        errorClass: CursorDirectionError,
        expectedCode: "database-cursor-direction",
        construct: (options) => new CursorDirectionError("before", "after", options),
    },
    {
        className: "DatabaseBootCheckFailedError",
        errorClass: DatabaseBootCheckFailedError,
        expectedCode: "database-boot-check-failed",
        construct: (options) => new DatabaseBootCheckFailedError("primary", "unreachable", "the target is down", options),
    },
    {
        className: "DatabaseConfigInvalidError",
        errorClass: DatabaseConfigInvalidError,
        expectedCode: "database-config-invalid",
        construct: (options) =>
            new DatabaseConfigInvalidError("database.connections.primary.pool.max", "must be a positive integer.", options),
    },
    {
        className: "DatabaseConfigMissingError",
        errorClass: DatabaseConfigMissingError,
        expectedCode: "database-config-missing",
        construct: (options) => new DatabaseConfigMissingError("database.default", options),
    },
    {
        className: "DatabaseEnvInvalidError",
        errorClass: DatabaseEnvInvalidError,
        expectedCode: "database-env-invalid",
        construct: (options) =>
            new DatabaseEnvInvalidError(
                "DB_SSL_CA_PATH",
                "certificate material (DB_SSL_CA_PATH) is set while DB_SSL_MODE is unset — " +
                "the material would silently do nothing.",
                options
            ),
    },
    {
        className: "DatabaseNotConfiguredError",
        errorClass: DatabaseNotConfiguredError,
        expectedCode: "database-not-configured",
        construct: (options) => new DatabaseNotConfiguredError(options),
    },
    {
        className: "EmptyResultError",
        errorClass: EmptyResultError,
        expectedCode: "database-empty-result",
        construct: (options) => new EmptyResultError("select id from users", options),
    },
    {
        className: "EntityNotFoundError",
        errorClass: EntityNotFoundError,
        expectedCode: "database-entity-not-found",
        construct: (options) =>
            new EntityNotFoundError("findOrFail()", "users", "select \"users\".\"id\" as \"c0\" from \"users\" where \"users\".\"id\" = $1 limit 1", options),
    },
    {
        className: "ImmutableColumnChangedError",
        errorClass: ImmutableColumnChangedError,
        expectedCode: "database-immutable-column-changed",
        construct: (options) => new ImmutableColumnChangedError("users", null, "id", "primary-key", false, options),
    },
    {
        className: "ManualTransactionOpenError",
        errorClass: ManualTransactionOpenError,
        expectedCode: "database-manual-transaction-open",
        construct: (options) => new ManualTransactionOpenError("primary", options),
    },
    {
        className: "NoCreationSchemaError",
        errorClass: NoCreationSchemaError,
        expectedCode: "database-no-creation-schema",
        construct: (options) => new NoCreationSchemaError("mail_history", options),
    },
    {
        className: "SearchPathSchemaMissingError",
        errorClass: SearchPathSchemaMissingError,
        expectedCode: "database-search-path-schema-missing",
        construct: (options) => new SearchPathSchemaMissingError("mail_history", "app", "public", options),
    },
    {
        className: "PoolClosedError",
        errorClass: PoolClosedError,
        expectedCode: "database-pool-closed",
        construct: (options) => new PoolClosedError("primary", ConnectionSide.Read, options),
    },
    {
        className: "DatabaseClosedError",
        errorClass: DatabaseClosedError,
        expectedCode: "database-closed",
        construct: (options) => new DatabaseClosedError("primary", options),
    },
    {
        className: "QueryExecutionError",
        errorClass: QueryExecutionError,
        expectedCode: "database-query-failed",
        construct: (options) =>
            new QueryExecutionError(
                "insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\"",
                { sqlState: "23503", sql: "insert into posts (user_id) values ($1)", parameterCount: 1 },
                options
            ),
    },
    {
        className: "DeadlockDetectedError",
        errorClass: DeadlockDetectedError,
        expectedCode: "database-deadlock-detected",
        construct: (options) =>
            new DeadlockDetectedError(
                "deadlock detected",
                { sqlState: "40P01", sql: "update accounts set balance = balance - $1 where id = $2", parameterCount: 2 },
                options
            ),
    },
    {
        className: "RelationIntegrityError",
        errorClass: RelationIntegrityError,
        expectedCode: "database-relation-integrity",
        construct: (options) => new RelationIntegrityError("author", "posts", "users", options),
    },
    {
        className: "RepositoryDefinitionError",
        errorClass: RepositoryDefinitionError,
        expectedCode: "database-repository-definition-invalid",
        construct: (options) =>
            new RepositoryDefinitionError("PostRepository", "the relation 'author' found no foreign key from 'posts' to 'users'", options),
    },
    {
        className: "RequestOwnedObjectError",
        errorClass: RequestOwnedObjectError,
        expectedCode: "database-request-owned-object",
        construct: (options) => new RequestOwnedObjectError("other-request", "orders", "Order", options),
    },
    {
        className: "RowNotPersistedError",
        errorClass: RowNotPersistedError,
        expectedCode: "database-row-not-persisted",
        construct: (options) => new RowNotPersistedError("users", options),
    },
    {
        className: "SerializationFailureError",
        errorClass: SerializationFailureError,
        expectedCode: "database-serialization-failure",
        construct: (options) =>
            new SerializationFailureError(
                "could not serialize access due to read/write dependencies among transactions",
                { sqlState: "40001", sql: "update stock set quantity = quantity - $1 where sku = $2", parameterCount: 2 },
                options
            ),
    },
    {
        className: "StagedWritesPendingError",
        errorClass: StagedWritesPendingError,
        expectedCode: "database-staged-writes-pending",
        construct: (options) => new StagedWritesPendingError(3, options),
    },
    {
        className: "StaleEntityError",
        errorClass: StaleEntityError,
        expectedCode: "database-stale-entity",
        construct: (options) => new StaleEntityError("update-affected-no-row", "orders", "Order", true, options),
    },
    {
        className: "UniqueViolationError",
        errorClass: UniqueViolationError,
        expectedCode: "database-unique-violation",
        construct: (options) =>
            new UniqueViolationError(
                "duplicate key value violates unique constraint \"users_email_key\"",
                { sqlState: "23505", sql: "insert into users (email) values ($1)", parameterCount: 1, constraintName: "users_email_key" },
                options
            ),
    },
    {
        className: "SqlCompilationError",
        errorClass: SqlCompilationError,
        expectedCode: "database-sql-compilation-failed",
        construct: (options) =>
            new SqlCompilationError("Named parameter :missing has no matching key.", {
                parameterName: "missing",
                cause: options?.cause,
            }),
    },
    {
        className: "TransactionAbortedError",
        errorClass: TransactionAbortedError,
        expectedCode: "database-transaction-aborted",
        construct: (options) => new TransactionAbortedError("primary", options),
    },
    {
        className: "TransactionSettledError",
        errorClass: TransactionSettledError,
        expectedCode: "database-transaction-settled",
        construct: (options) => new TransactionSettledError("primary", "committed", "handle use", options),
    },
    {
        className: "TransactionOptionsInvalidError",
        errorClass: TransactionOptionsInvalidError,
        expectedCode: "database-transaction-options-invalid",
        construct: (options) =>
            new TransactionOptionsInvalidError("Transaction option 'retries' must be a non-negative safe integer.", {
                optionName: "retries",
                cause: options?.cause,
            }),
    },
    {
        className: "AfterCommitHookError",
        errorClass: AfterCommitHookError,
        expectedCode: "database-after-commit-hook-failed",
        construct: (options) => new AfterCommitHookError("primary", 1, options),
    },
    {
        className: "UncopyableEntityError",
        errorClass: UncopyableEntityError,
        expectedCode: "database-uncopyable-entity",
        construct: (options) => new UncopyableEntityError("Order", options),
    },
    {
        className: "UnitOfWorkUnavailableError",
        errorClass: UnitOfWorkUnavailableError,
        expectedCode: "database-unit-of-work-unavailable",
        construct: (options) => new UnitOfWorkUnavailableError("no-scope", "stage()", options),
    },
    {
        className: "UnknownConnectionError",
        errorClass: UnknownConnectionError,
        expectedCode: "database-unknown-connection",
        construct: (options) => new UnknownConnectionError("anlaytics", ["primary", "analytics"], options),
    },
    {
        className: "UnrepresentableTemporalValueError",
        errorClass: UnrepresentableTemporalValueError,
        expectedCode: "database-temporal-unrepresentable",
        construct: (options) => new UnrepresentableTemporalValueError("date", "infinity", options),
    },
    {
        className: "InvalidCursorError",
        errorClass: InvalidCursorError,
        expectedCode: "database-cursor-invalid",
        construct: (options) => new InvalidCursorError(options),
    },
    {
        className: "LockNotAvailableError",
        errorClass: LockNotAvailableError,
        expectedCode: "database-lock-not-available",
        construct: (options) =>
            new LockNotAvailableError(
                "could not obtain lock on row in relation \"accounts\"",
                { sqlState: "55P03", sql: "select * from accounts where id = $1 for update nowait", parameterCount: 1 },
                options
            ),
    },
    {
        className: "LockOutsideTransactionError",
        errorClass: LockOutsideTransactionError,
        expectedCode: "database-lock-outside-transaction",
        construct: (options) => new LockOutsideTransactionError("primary", LockStrength.Update, options),
    },
    {
        className: "QueryBuildError",
        errorClass: QueryBuildError,
        expectedCode: "database-query-build-invalid",
        construct: (options) => new QueryBuildError("values() was given no rows", options),
    },
    {
        className: "RecordNotFoundError",
        errorClass: RecordNotFoundError,
        expectedCode: "database-record-not-found",
        construct: (options) => new RecordNotFoundError("select id from users where id = $1", options),
    },
    {
        className: "SavepointScopeConflictError",
        errorClass: SavepointScopeConflictError,
        expectedCode: "database-savepoint-scope-conflict",
        construct: (options) =>
            new SavepointScopeConflictError(
                "primary",
                { conflict: SavepointScopeConflict.OutsideOpenScope, work: "statement", openScope: "voltis_savepoint_1" },
                options
            ),
    },
    {
        className: "SchemaDefinitionError",
        errorClass: SchemaDefinitionError,
        expectedCode: "database-schema-definition-invalid",
        construct: (options) =>
            new SchemaDefinitionError(
                "two properties map to the same column name",
                { tableName: "users", columnName: "user_id" },
                options
            ),
    },
    {
        className: "StatementTimeoutError",
        errorClass: StatementTimeoutError,
        expectedCode: "database-statement-timeout",
        construct: (options) =>
            new StatementTimeoutError(
                "canceling statement due to statement timeout",
                { sqlState: "57014", sql: "select pg_sleep($1)", parameterCount: 1 },
                options
            ),
    },
    {
        className: "StreamIdleTimeoutError",
        errorClass: StreamIdleTimeoutError,
        expectedCode: "database-stream-idle-timeout",
        construct: (options) =>
            new StreamIdleTimeoutError(30_000, { sql: "select id from events order by id", parameterCount: 0 }, options),
    },
    {
        className: "TransactionStreamOpenError",
        errorClass: TransactionStreamOpenError,
        expectedCode: "database-transaction-stream-open",
        construct: (options) => new TransactionStreamOpenError("primary", options),
    },
    {
        className: "UnrepresentableNumericValueError",
        errorClass: UnrepresentableNumericValueError,
        expectedCode: "database-unrepresentable-numeric-value",
        construct: (options) => new UnrepresentableNumericValueError("number", "9007199254740993", options),
    },
    {
        className: "UnrestrictedWriteError",
        errorClass: UnrestrictedWriteError,
        expectedCode: "database-unrestricted-write-refused",
        construct: (options) => new UnrestrictedWriteError("delete", "users", options),
    },
    {
        className: "UntrackedRowError",
        errorClass: UntrackedRowError,
        expectedCode: "database-untracked-row",
        construct: (options) => new UntrackedRowError("carries-generated-key", "users", null, options),
    },
    {
        className: "UpsertRaceError",
        errorClass: UpsertRaceError,
        expectedCode: "database-upsert-race",
        construct: (options) => new UpsertRaceError("firstOrCreate()", "tags", options),
    },
    {
        className: "WriteOrderCycleError",
        errorClass: WriteOrderCycleError,
        expectedCode: "database-write-order-cycle",
        construct: (options) => new WriteOrderCycleError(["authors", "books"], options),
    },
];

const catalogueRows = ERROR_CATALOGUE.map(
    (entry) => [entry.className, entry] as const
);

describe("Database module errors", () => {
    describe("the family base — DatabaseError", () => {
        test.each(catalogueRows)("%s is instanceof DatabaseError, enabling one catch-all handler mapping", (_, entry) => {
            // Userland binds `{ exceptions: [DatabaseError], handler: … }`
            // once; prototype-chain dispatch reaches every subclass only
            // if every subclass actually extends the family base.
            expect(entry.construct()).toBeInstanceOf(DatabaseError);
        });

        test.each(catalogueRows)("%s is instanceof Error — a real JS Error subtype, not a value-object impostor", (_, entry) => {
            expect(entry.construct()).toBeInstanceOf(Error);
        });

        test("the base itself carries the minification-safe displayName", () => {
            expect(DatabaseError.displayName).toBe("DatabaseError");
        });
    });

    describe("displayName + name minification-safety contract", () => {
        // The exception reporter reads `name` to label log records and
        // `displayName` survives identifier-mangling production
        // bundles — both must match the class name exactly.
        test.each(catalogueRows)("%s carries the contract pair", (_, entry) => {
            expect(entry.errorClass.displayName).toBe(entry.className);
            expect(entry.construct().name).toBe(entry.className);
        });
    });

    describe("machine-readable codes are stable identifiers", () => {
        test.each(catalogueRows)("%s advertises its exact kebab-case code", (_, entry) => {
            expect(entry.construct().code).toBe(entry.expectedCode);
        });

        test("codes are unique across the family — logs and alert rules can match on them unambiguously", () => {
            const codes = ERROR_CATALOGUE.map((entry) => entry.expectedCode);

            expect(new Set(codes).size).toBe(codes.length);
        });

        test("the query-failure and query-build codes keep compile-time narrowing — each subclass declares its own literal and each base its closed union", () => {
            // The annotations ARE the pin, held by `bun run typecheck`:
            // widening any of these declarations back to `string` makes
            // the assignments below illegal. Callers typed against the
            // codes (exhaustive switches, Record keys) rely on exactly
            // this narrowing.
            const queryStatementDetails = { sqlState: null, sql: "select 1", parameterCount: 0 };
            const deadlockCode: "database-deadlock-detected" =
                new DeadlockDetectedError("deadlock detected", queryStatementDetails).code;
            const serializationCode: "database-serialization-failure" =
                new SerializationFailureError("could not serialize access", queryStatementDetails).code;
            const uniqueViolationCode: "database-unique-violation" =
                new UniqueViolationError("duplicate key value", { ...queryStatementDetails, constraintName: null }).code;
            const uniqueViolationAsFamilyCode: DatabaseQueryFailureCode = uniqueViolationCode;
            const familyCode: DatabaseQueryFailureCode =
                new QueryExecutionError("query failed", queryStatementDetails).code;
            const buildFamilyCode: DatabaseQueryBuildCode = new QueryBuildError("values() was given no rows").code;
            const directionCode: "database-cursor-direction" = new CursorDirectionError("before", "after").code;

            expect(deadlockCode).toBe("database-deadlock-detected");
            expect(serializationCode).toBe("database-serialization-failure");
            expect(uniqueViolationAsFamilyCode).toBe("database-unique-violation");
            expect(familyCode).toBe("database-query-failed");
            expect(buildFamilyCode).toBe("database-query-build-invalid");
            expect(directionCode).toBe("database-cursor-direction");
        });
    });

    describe("cause chaining for diagnostic traces", () => {
        test.each(catalogueRows)("%s preserves a cause through its options", (_, entry) => {
            const cause = new Error("the originating driver failure");

            expect(entry.construct({ cause }).cause).toBe(cause);
        });
    });

    describe("catalogue completeness", () => {
        test("the table covers every concrete error class in the Errors/ directory — proven by scanning the real source tree, both directions", () => {
            // A literal count can only watch the table's own length — it
            // cannot see a new Errors/ file landing without a catalogue
            // row (the family-wide invariants above would silently skip
            // the new class), nor tell a removed row from a removed
            // class. Scanning the directory turns the promise into the
            // assertion: the catalogue and the tree must be the SAME
            // set, so drift in either direction fails naming the class.
            const errorsDirectoryPath = fileURLToPath(new URL("../../../Errors", import.meta.url));

            const classNamesInDirectory = readdirSync(errorsDirectoryPath)
                .filter((fileName) => fileName.endsWith(".ts"))
                .map((fileName) => fileName.slice(0, -".ts".length))
                .filter((className) => className !== "DatabaseError")
                .sort();

            const classNamesInCatalogue = ERROR_CATALOGUE
                .map((catalogueEntry) => catalogueEntry.className)
                .sort();

            expect(classNamesInCatalogue).toEqual(classNamesInDirectory);
        });
    });

    describe("ConnectionAcquireTimeoutError — structured fields and the snapshot message", () => {
        test("carries the pool identity, budget and live stats as typed fields", () => {
            const error = new ConnectionAcquireTimeoutError("primary", ConnectionSide.Write, 10_000, SNAPSHOT_STATS, 1);

            expect(error.connectionName).toBe("primary");
            expect(error.side).toBe(ConnectionSide.Write);
            expect(error.timeoutMs).toBe(10_000);
            expect(error.poolStats).toBe(SNAPSHOT_STATS);
        });

        test("the message embeds the snapshot verbatim — the exhausted pool describes itself at the failure site", () => {
            const error = new ConnectionAcquireTimeoutError("primary", ConnectionSide.Write, 10_000, SNAPSHOT_STATS, 1);

            expect(error.message).toBe(
                "Acquiring a connection from the 'primary' (write) pool timed out " +
                "after 10000ms — 0/1 connections in use, 0 creating, 1 callers waiting. " +
                "Raise pool.max, reduce query time, or check for connection leaks."
            );
        });
    });

    describe("ConnectionFailedError / ConnectionLostError — the two-branch detail composition", () => {
        test("with a failure detail the message reads target — detail, full stop", () => {
            const failed = new ConnectionFailedError(REDACTED_TARGET, "connection refused");
            const lost = new ConnectionLostError(REDACTED_TARGET, "terminating connection due to administrator command");

            expect(failed.message).toBe(
                `Could not establish a database connection to ${REDACTED_TARGET} — connection refused.`
            );
            expect(lost.message).toBe(
                `The database connection to ${REDACTED_TARGET} was lost — terminating connection due to administrator command.`
            );
        });

        test("with a null detail the message ends at the target — no dangling dash", () => {
            const failed = new ConnectionFailedError(REDACTED_TARGET, null);
            const lost = new ConnectionLostError(REDACTED_TARGET, null);

            expect(failed.message).toBe(`Could not establish a database connection to ${REDACTED_TARGET}.`);
            expect(lost.message).toBe(`The database connection to ${REDACTED_TARGET} was lost.`);
        });

        test("both carry the redacted target as a typed field", () => {
            expect(new ConnectionFailedError(REDACTED_TARGET, null).targetDescription).toBe(REDACTED_TARGET);
            expect(new ConnectionLostError(REDACTED_TARGET, null).targetDescription).toBe(REDACTED_TARGET);
        });
    });

    describe("DatabaseBootCheckFailedError — detail composition trims exactly one trailing full stop", () => {
        test("a detail ending in a full stop composes without doubling it", () => {
            const error = new DatabaseBootCheckFailedError("primary", "unreachable", "the target is down.");

            expect(error.message).toContain(": the target is down. 'database.bootCheck' is \"require\"");
            expect(error.message).not.toContain("down..");
        });

        test("exactly ONE trailing full stop is trimmed — a doubled one keeps its first", () => {
            const error = new DatabaseBootCheckFailedError("primary", "unreachable", "the target is down..");

            expect(error.message).toContain(": the target is down.. ");
        });

        test("a null detail drops the colon segment entirely", () => {
            const error = new DatabaseBootCheckFailedError("primary", "unreachable", null);

            expect(error.message).toContain("failed for connection 'primary'. 'database.bootCheck'");
            expect(error.connectionName).toBe("primary");
        });

        test("the reason is carried as a field, so a caller can tell a version floor from a dead target without reading prose", () => {
            expect(new DatabaseBootCheckFailedError("primary", "unreachable", null).reason).toBe("unreachable");
            expect(new DatabaseBootCheckFailedError("primary", "unsupported", null).reason).toBe("unsupported");
        });

        test("the unsupported arm says the floor aborts under EVERY mode — relaxing bootCheck is not the remedy it is for a dead target", () => {
            const error = new DatabaseBootCheckFailedError(
                "primary",
                "unsupported",
                "the server is PostgreSQL 17.13 (server_version_num 170013) — Voltis requires PostgreSQL 18 or later"
            );

            expect(error.message).toContain("on an unsupported server: the server is PostgreSQL 17.13");
            expect(error.message).toContain("aborts under every 'database.bootCheck' mode that runs the check, \"warn\" and \"require\" alike");
            expect(error.message).toContain("upgrade the server");

            // The unreachable arm's remedy must NOT appear here: relaxing
            // the mode does not make an unsupported server supported.
            expect(error.message).not.toContain("relax bootCheck");
        });

        test("the unsupported arm trims its detail's trailing full stop the same way", () => {
            const error = new DatabaseBootCheckFailedError("primary", "unsupported", "the server is too old.");

            expect(error.message).toContain("on an unsupported server: the server is too old. ");
            expect(error.message).not.toContain("old..");
        });
    });

    describe("DatabaseConfigInvalidError — presence with the wrong shape", () => {
        test("carries the offending key path and points at config/database.ts", () => {
            const error = new DatabaseConfigInvalidError(
                "database.connections.primary.pool.max",
                "must be a positive integer."
            );

            expect(error.configKeyPath).toBe("database.connections.primary.pool.max");
            expect(error.message).toContain("'database.connections.primary.pool.max' is invalid");
            expect(error.message).toContain("must be a positive integer.");
            expect(error.message).toContain("config/database.ts");
        });
    });

    describe("DatabaseConfigMissingError — absence of a required key", () => {
        test("carries the missing key and ends by saying where a complete config/database.ts is", () => {
            const error = new DatabaseConfigMissingError("database.default");

            expect(error.missingKey).toBe("database.default");
            expect(error.message).toContain("'database.default' is not set");
            expect(error.message).toEndWith(StarterConfigFile.whereToFind("database.ts"));
        });
    });

    describe("DatabaseEnvInvalidError — an env combination that cannot take effect", () => {
        test("carries the offending variable and steers to the environment, not config/database.ts", () => {
            // The config sibling's message points at config/database.ts;
            // an env-level failure pointing there would misdirect the
            // fix, so this class steers to the environment instead.
            const error = new DatabaseEnvInvalidError(
                "DB_SSL_CA_PATH",
                "certificate material (DB_SSL_CA_PATH) is set while DB_SSL_MODE is unset."
            );

            expect(error.variableName).toBe("DB_SSL_CA_PATH");
            expect(error.message).toContain("Database env value 'DB_SSL_CA_PATH' is invalid");
            expect(error.message).toContain("Fix it in your environment");
            expect(error.message).not.toContain("config/database.ts");
        });
    });

    describe("DatabaseNotConfiguredError — using the database from the declared no-database state", () => {
        test("the message names the null default, the fix, and the ORM's uses of the default connection beside db() and DB", () => {
            const error = new DatabaseNotConfiguredError();

            expect(error.message).toContain("'database.default' is null");
            expect(error.message).toContain("database.connections");
            expect(error.message).toContain("db(), DB, an injected DatabaseConnection, or a repository, commit() or transactional()");
        });
    });

    describe("EmptyResultError — a single-value read over nothing", () => {
        test("carries the statement and steers the caller to selectOne() for optional reads", () => {
            const error = new EmptyResultError("select id from users where email = $1");

            expect(error.sql).toBe("select id from users where email = $1");
            expect(error.message).toContain("produced none");
            expect(error.message).toContain("select id from users where email = $1");
            expect(error.message).toContain("selectOne()");
        });
    });

    describe("AmbiguousColumnError — a single-value read over a duplicated first column", () => {
        test("carries the collapsed name and statement, and steers to distinct aliases", () => {
            const error = new AmbiguousColumnError(
                "id",
                "select a.id, b.id from authors a join books b on b.author_id = a.id"
            );

            expect(error.columnName).toBe("id");
            expect(error.sql).toBe("select a.id, b.id from authors a join books b on b.author_id = a.id");
            expect(error.message).toContain("its name 'id' recurs in the projection");
            expect(error.message).toContain("the first column's cell is unrecoverable");
            expect(error.message).toContain("Alias the columns distinctly");
        });
    });

    describe("CommitInReadOnlyTransactionError — a commit with writes inside a read-only transaction", () => {
        test.each([ConnectionSide.Read, ConnectionSide.Write])("names the connection and the %s side the transaction runs on, says the server refuses its writes to the application's tables, and gives both ways out, the second never through db().read", (side) => {
            const error = new CommitInReadOnlyTransactionError("analytics", side);

            expect([error.connectionName, error.side]).toEqual(["analytics", side]);
            expect(error.message).toBe(
                `commit() ran inside a read-only transaction on the ${side} side of connection 'analytics', where the ` +
                "server refuses writes to the application's tables, so the commit sent nothing. Stage and commit the " +
                "writes outside the read-only transaction, or in a read-write transaction (not one opened through " +
                "db().read)."
            );
        });
    });

    describe("PoolClosedError — acquiring from a drained pool", () => {
        test("names the pool by connection and side", () => {
            const error = new PoolClosedError("primary", ConnectionSide.Read);

            expect(error.connectionName).toBe("primary");
            expect(error.side).toBe(ConnectionSide.Read);
            expect(error.message).toContain("'primary' (read) database pool is closed");
            expect(error.message).toContain("drained for shutdown");
        });
    });

    describe("DatabaseClosedError — requesting a connection after shutdown", () => {
        test("names the connection that was refused at the closed door", () => {
            const error = new DatabaseClosedError("analytics");

            expect(error.connectionName).toBe("analytics");
            expect(error.message).toContain("The database layer is closed");
            expect(error.message).toContain("the 'analytics' connection can no longer be opened");
            expect(error.message).toContain("the application is stopping");
        });
    });

    describe("QueryExecutionError — server failures with redacted parameters", () => {
        test("with a SQLSTATE the message carries it parenthesised, plus statement and parameter count", () => {
            const error = new QueryExecutionError(
                "insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\"",
                { sqlState: "23503", sql: "insert into posts (user_id) values ($1)", parameterCount: 1 }
            );

            expect(error.message).toBe(
                "Database query failed (SQLSTATE 23503): insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\" " +
                "— statement: insert into posts (user_id) values ($1) — parameters: 1 (values withheld by Voltis)."
            );
            expect(error.sqlState).toBe("23503");
            expect(error.sql).toBe("insert into posts (user_id) values ($1)");
            expect(error.parameterCount).toBe(1);
        });

        test("with no SQLSTATE the parenthesised segment disappears entirely", () => {
            const error = new QueryExecutionError(
                "server closed the channel",
                { sqlState: null, sql: "select 1", parameterCount: 0 }
            );

            expect(error.message).toStartWith("Database query failed: server closed the channel");
            expect(error.message).not.toContain("SQLSTATE");
            expect(error.sqlState).toBe(null);
        });

        test("the message always declares Voltis's own conduct — '(values withheld by Voltis)' is part of the contract", () => {
            // The suffix is scoped to the actor deliberately: Voltis
            // appends no parameter values, but the server's primary
            // message directly before it may quote an offending
            // literal (the 22xxx input-syntax family) — a bare
            // "values redacted" beside such a message would assert
            // the opposite of what the reader sees.
            const error = new QueryExecutionError("x", { sqlState: null, sql: "select 1", parameterCount: 3 });

            expect(error.message).toContain("parameters: 3 (values withheld by Voltis).");
        });
    });

    describe("SqlCompilationError — the compiler owns the message, the field carries attribution", () => {
        test("parameterName travels structurally when a nameable parameter is at fault", () => {
            const error = new SqlCompilationError("Named parameter :missing has no matching key.", {
                parameterName: "missing",
            });

            expect(error.parameterName).toBe("missing");
        });

        test("parameterName is null when the failure names no single parameter", () => {
            expect(new SqlCompilationError("A template interpolation is undefined.").parameterName).toBe(null);
        });
    });

    describe("UnknownConnectionError — a typo'd name lists what IS configured", () => {
        test("carries the requested name and the configured list, joined in the message", () => {
            const error = new UnknownConnectionError("anlaytics", ["primary", "analytics"]);

            expect(error.connectionName).toBe("anlaytics");
            expect(error.configuredConnectionNames).toEqual(["primary", "analytics"]);
            expect(error.message).toContain("No database connection named 'anlaytics'");
            expect(error.message).toContain("Configured connections: primary, analytics.");
        });

        test("an empty configured list renders as '(none)' — absence is spelled out, never blank", () => {
            const error = new UnknownConnectionError("primary", []);

            expect(error.message).toContain("Configured connections: (none).");
        });
    });

    describe("DeadlockDetectedError — typed identity on the QueryExecutionError family", () => {
        test("keeps the family template with a condition-naming label and the retry-steering tail", () => {
            const error = new DeadlockDetectedError(
                "deadlock detected",
                { sqlState: "40P01", sql: "update accounts set balance = balance - $1 where id = $2", parameterCount: 2 }
            );

            expect(error.message).toContain("Database deadlock detected (SQLSTATE 40P01): deadlock detected");
            expect(error.message).toContain("parameters: 2 (values withheld by Voltis).");
            expect(error.message).toContain("Safe to retry");
            expect(error.message).toContain("'retries' transaction option");
        });

        test("subclassing adds identity without forking the family — existing QueryExecutionError handling keeps matching", () => {
            const error = new DeadlockDetectedError(
                "deadlock detected",
                { sqlState: "40P01", sql: "select 1", parameterCount: 0 }
            );

            expect(error).toBeInstanceOf(QueryExecutionError);
            expect(error.sqlState).toBe("40P01");
            expect(error.sql).toBe("select 1");
        });
    });

    describe("SerializationFailureError — the optimistic-isolation loser's typed identity", () => {
        test("the label is British prose while the class name keeps the Postgres condition spelling", () => {
            const error = new SerializationFailureError(
                "could not serialize access due to concurrent update",
                { sqlState: "40001", sql: "update stock set quantity = $1", parameterCount: 1 }
            );

            expect(error.message).toContain("Database serialisation failure (SQLSTATE 40001)");
            expect(error.message).toContain("Safe to retry: a re-run against a fresh snapshot");
            expect(error).toBeInstanceOf(QueryExecutionError);
        });
    });

    describe("UniqueViolationError — the duplicate-key race's typed identity", () => {
        test("keeps the family template under its own label, and names the constraint as a field", () => {
            const error = new UniqueViolationError(
                "duplicate key value violates unique constraint \"users_email_key\"",
                { sqlState: "23505", sql: "insert into users (email) values ($1)", parameterCount: 1, constraintName: "users_email_key" }
            );

            expect(error.message).toBe(
                "Database unique violation (SQLSTATE 23505): duplicate key value violates unique constraint \"users_email_key\" " +
                "— statement: insert into users (email) values ($1) — parameters: 1 (values withheld by Voltis)."
            );
            expect(error.constraintName).toBe("users_email_key");
        });

        test("a violation whose constraint the server did not name carries null, never an empty name", () => {
            const error = new UniqueViolationError(
                "duplicate key value violates unique constraint",
                { sqlState: "23505", sql: "insert into users (email) values ($1)", parameterCount: 1, constraintName: null }
            );

            expect(error.constraintName).toBeNull();
        });

        test("subclassing adds identity without forking the family — existing QueryExecutionError handling keeps matching", () => {
            const error = new UniqueViolationError(
                "duplicate key value violates unique constraint \"users_email_key\"",
                { sqlState: "23505", sql: "select 1", parameterCount: 0, constraintName: "users_email_key" }
            );

            expect(error).toBeInstanceOf(QueryExecutionError);
            expect(error.sqlState).toBe("23505");
            expect(error.sql).toBe("select 1");
        });
    });

    describe("TransactionAbortedError — the honest 25P02 surface", () => {
        test("names the connection and teaches both remedies: let the callback throw, or savepoint the fallible step", () => {
            const error = new TransactionAbortedError("primary");

            expect(error.connectionName).toBe("primary");
            expect(error.message).toContain("The transaction on connection 'primary' is aborted");
            expect(error.message).toContain("rolls back automatically");
            expect(error.message).toContain("trx.savepoint(");
        });

        test("carries the ORIGINAL failure as cause — the 25P02 noise must never bury what actually failed", () => {
            const originalFailure = new QueryExecutionError(
                "insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\"",
                { sqlState: "23503", sql: "insert into posts (user_id) values ($1)", parameterCount: 1 }
            );
            const error = new TransactionAbortedError("primary", { cause: originalFailure });

            expect(error.cause).toBe(originalFailure);
        });
    });

    describe("TransactionSettledError — a spent handle names how it settled", () => {
        test("a committed handle reads 'it committed'", () => {
            const error = new TransactionSettledError("primary", "committed", "handle use");

            expect(error.settledOutcome).toBe("committed");
            expect(error.work).toBe("handle use");
            expect(error.message).toContain("has already settled — it committed.");
            expect(error.message).toContain("single-use");
        });

        test("a rolled-back handle reads 'it rolled back'", () => {
            const error = new TransactionSettledError("primary", "rolled back", "handle use");

            expect(error.settledOutcome).toBe("rolled back");
            expect(error.message).toContain("has already settled — it rolled back.");
        });
    });

    describe("TransactionSettledError — a change to the unit of work from work the transaction left running names that change", () => {
        test("the message names the change, the connection and how the transaction settled, and says why it is refused and what to do", () => {
            const error = new TransactionSettledError("primary", "committed", "unit-of-work change");

            expect([error.work, error.settledOutcome, error.connectionName, error.code]).toEqual([
                "unit-of-work change",
                "committed",
                "primary",
                "database-transaction-settled",
            ]);
            expect(error.message).toBe(
                "An object was staged, removed, restored or unstaged, the staged writes committed or discarded, or an " +
                "after-commit callback queued, by work the transaction on connection 'primary' started and did not " +
                "await, after that transaction had settled — it committed. Work a transaction starts and does not " +
                "await cannot change the unit of work once the transaction has settled: a commit, from that work or a " +
                "later one, would write what is staged, and run what is queued, outside the transaction. Await " +
                "everything the transaction's work starts before the work returns."
            );
        });

        test("after a rollback it reads 'it rolled back', and never speaks of a handle", () => {
            const error = new TransactionSettledError("archive", "rolled back", "unit-of-work change");

            expect(error.message).toContain("the transaction on connection 'archive' started and did not await");
            expect(error.message).toContain("after that transaction had settled — it rolled back.");
            expect(error.message).not.toContain("handle");
        });
    });

    describe("TransactionSettledError — a job queued by work the transaction left running names that push", () => {
        test("the message names the connection and how the transaction settled, says why the push is refused and what to do, and speaks of no handle", () => {
            const error = new TransactionSettledError("primary", "rolled back", "queue push");

            expect([error.work, error.settledOutcome, error.connectionName, error.code]).toEqual([
                "queue push",
                "rolled back",
                "primary",
                "database-transaction-settled",
            ]);
            expect(error.message).toBe(
                "A job was queued by work the transaction on connection 'primary' started and did not await, after " +
                "that transaction had settled — it rolled back. A job exists only if every transaction around the " +
                "call stands, and this one was over before the job could stand or fall with it, so that work cannot " +
                "queue one, even inside a transaction it opens itself. Await everything the transaction's work " +
                "starts before the work returns."
            );
            expect(error.message).not.toContain("handle");
        });
    });

    describe("TransactionSettledError — rows read inside a transaction that settled before they came back name that read", () => {
        test("the message names the connection and how the transaction settled, says why the rows are not tracked, and speaks of no handle", () => {
            const error = new TransactionSettledError("primary", "rolled back", "tracked read");

            expect([error.work, error.settledOutcome, error.connectionName, error.code]).toEqual([
                "tracked read",
                "rolled back",
                "primary",
                "database-transaction-settled",
            ]);
            expect(error.message).toBe(
                "The rows of a repository read or an upsert came back, after the transaction on connection 'primary' " +
                "had settled — it rolled back — from a read it started and did not await. The read ran inside the " +
                "transaction, so the rows show what the transaction had changed, which a rollback undoes; they are " +
                "not tracked. Await everything the transaction's work starts before the work returns."
            );
            expect(error.message).not.toContain("handle");
        });
    });

    describe("UnitOfWorkUnavailableError — names every kind of scope the unit of work lives in, a job's attempt among them", () => {
        test("no-scope says the code runs outside any HTTP request, console command or job, and how to open a scope of its own", () => {
            const error = new UnitOfWorkUnavailableError("no-scope", "stage()");

            expect([error.reason, error.operation, error.code]).toEqual(["no-scope", "stage()", "database-unit-of-work-unavailable"]);
            expect(error.message).toBe(
                "stage() needs the unit of work, which lives in a request scope, and no scope is active: this code runs " +
                "outside any HTTP request, console command or job (a module's boot(), the serve process, or a command " +
                "declaring runsInRequestScope = false). Run work outside a request through container.runInScope(...), " +
                "which opens a scope of its own and ends it when the work settles."
            );
        });

        test("scope-ended says the work outlived the HTTP request, console command or job that started it, and to await it before that returns", () => {
            const error = new UnitOfWorkUnavailableError("scope-ended", "commit()");

            expect([error.reason, error.operation]).toEqual(["scope-ended", "commit()"]);
            expect(error.message).toBe(
                "commit() ran after the request scope it belongs to had ended, or was still running when it ended: a " +
                "promise or timer outlived the HTTP request, console command or job that started it, and that scope's " +
                "unit of work is gone. Await the work before the handler, command or job returns."
            );
        });
    });

    describe("TransactionOptionsInvalidError — the throw site owns the message, the field carries attribution", () => {
        test("optionName travels structurally when one nameable option is at fault", () => {
            const error = new TransactionOptionsInvalidError(
                "Transaction option 'retries' must be a non-negative safe integer (received -1).",
                { optionName: "retries" }
            );

            expect(error.optionName).toBe("retries");
        });

        test("optionName is null when the failure names no single option — a combination or context misuse", () => {
            expect(new TransactionOptionsInvalidError("beginTransaction() was called while a transaction is active.").optionName)
                .toBe(null);
        });
    });

    describe("AfterCommitHookError — the commit stood; only the follow-up failed", () => {
        test("states durability outright and carries the hook's position in registration order", () => {
            const error = new AfterCommitHookError("primary", 2);

            expect(error.connectionName).toBe("primary");
            expect(error.hookPosition).toBe(2);
            expect(error.message).toContain("The transaction had already COMMITTED");
            expect(error.message).toContain("(position 2)");
            expect(error.message).toContain('"log" mode logs a failed hook at error level and still runs the rest');
        });

        test("names what did not run as the hooks registered after the failing one, never the hooks after the commit", () => {
            const error = new AfterCommitHookError("primary", 2);

            expect(error.message).toContain("The hooks registered after this one were not run.");
            expect(error.message).not.toContain("after it were not run");
        });

        test("after a commit() with nothing to write, says the callback ran and that only those queued after it were skipped", () => {
            const error = new AfterCommitHookError(null, 1);

            expect(error.connectionName).toBe(null);
            expect(error.message).toContain("It ran after a commit() that had nothing to write, so no data was at stake.");
            expect(error.message).toContain("The callbacks queued after this one were not run.");
            expect(error.message).toContain('"log" mode logs a failed callback at error level and still runs the rest');
        });
    });
    describe("CursorDirectionError — a cursor handed to the wrong side of the walk", () => {
        test("is a QueryBuildError carrying both directions as fields, and names them under the family lead-in", () => {
            const error = new CursorDirectionError("before", "after");

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.givenAs).toBe("before");
            expect(error.mintedAs).toBe("after");
            expect(error.message).toBe("The query cannot be built: the cursor given to before was minted as a nextCursor — pass it as after");
        });

        test("the mirror — a previousCursor given as after — names the previous cursor", () => {
            const error = new CursorDirectionError("after", "before");

            expect(error.givenAs).toBe("after");
            expect(error.mintedAs).toBe("before");
            expect(error.message).toBe("The query cannot be built: the cursor given to after was minted as a previousCursor — pass it as before");
        });
    });
    describe("UntrackedRowError — value-of-another-object names the table asked for and what the value belongs to", () => {
        test("says the value is part of the object it was read off, and how to store its values as a row instead", () => {
            const error = new UntrackedRowError("value-of-another-object", "essays", null);

            expect([error.reason, error.tableName, error.entityName, error.otherTableName]).toEqual(["value-of-another-object", "essays", null, null]);
            expect(error.message).toBe(
                "The unit of work cannot take a value read off an object it handed out — a jsonb document or a list " +
                "cell of a row, a collection an entity holds — through a repository of table 'essays': the value " +
                "belongs to the object it was read off and is written with it, never as a row or an entity of its " +
                "own. To store its values as a new row, pass them to make(); to change the value, change the object " +
                "it was read off, and stage that."
            );
        });
    });

    describe("UntrackedRowError — other-table names the table asked for and the object's own", () => {
        test("carries the object's table as a field, and the message names the object by it and the repository by the table asked for", () => {
            const error = new UntrackedRowError("other-table", "posts", null, { otherTableName: "users" });

            expect([error.reason, error.tableName, error.otherTableName, error.entityName]).toEqual(["other-table", "posts", "users", null]);
            expect(error.message).toBe(
                "The unit of work cannot take a row of table 'users' through a repository of table 'posts': an object is " +
                "written, handed back by persisted(), or given relations by load(), only through a repository of the " +
                "table it belongs to — the one this request loaded it from, or staged or made it for."
            );
        });

        test("names an entity by its class and its own table", () => {
            const error = new UntrackedRowError("other-table", "customers", "Order", { otherTableName: "orders" });

            expect(error.message).toContain("cannot take an entity of class 'Order' (table 'orders') through a repository of table 'customers'");
        });

        test("when the object's table and the table asked for share a name, the message says the repository is of another declaration of it", () => {
            const error = new UntrackedRowError("other-table", "essays", null, { otherTableName: "essays" });

            expect(error.message).toContain("cannot take a row of table 'essays' through a repository of another declaration of table 'essays': ");
        });

        test("constructed without the object's table, it names the object without one and still names the table asked for", () => {
            const error = new UntrackedRowError("other-table", "posts", null);

            expect(error.otherTableName).toBeNull();
            expect(error.message).toContain("The unit of work cannot take an object through a repository of table 'posts'");
        });

        test.each([
            "not-request-owned",
            "value-of-another-object",
            "carries-generated-key",
            "tracked-elsewhere",
            "part-owned-elsewhere",
            "primary-key-collision",
            "not-tracked",
            "deleted-by-commit",
            "row-written-twice",
        ] as const)("a %s refusal concerns the table asked for alone, so it keeps no other table given to it, and names none", (reason) => {
            const error = new UntrackedRowError(reason, "posts", null, { otherTableName: "users" });

            expect(error.otherTableName).toBeNull();
            expect(error.message).toContain("posts");
            expect(error.message).not.toContain("users");
        });

        test("keeps a cause given beside the object's table", () => {
            const cause = new Error("the originating failure");

            expect(new UntrackedRowError("other-table", "posts", null, { cause: cause, otherTableName: "users" }).cause).toBe(cause);
        });
    });
});
