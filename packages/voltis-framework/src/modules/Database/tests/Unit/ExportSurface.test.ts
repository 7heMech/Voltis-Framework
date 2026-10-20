import { describe, expect, test } from "bun:test";

import * as databaseBarrel from "@voltis/modules/Database/main";
import { DB } from "@voltis/modules/Database/DB";
import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { db } from "@voltis/modules/Database/Helpers/db";
import type {
    DatabaseQueryBuildCode,
    DatabaseTransaction,
    SavepointScopeConflict,
    IdentifierFragment,
    ManualDatabaseTransaction,
    PendingQuery,
    SqlInterpolation,
} from "@voltis/modules/Database/main";
// @ts-expect-error — voltis/application is the aggregate repository contract's one import path
import type { AggregateRepositoryContract as ContractOnTheDatabaseBarrel } from "@voltis/modules/Database/main";

describe("voltis/database export surface", () => {
    test("the runtime surface is EXACTLY the deliberate public API — additions and leaks both fail here", () => {
        // Type-only exports carry no runtime key; this pins every
        // VALUE the barrel ships. A new export is a public-API
        // decision and must be made here deliberately.
        expect(Object.keys(databaseBarrel).sort()).toEqual([
            "AfterCommitHookError",
            "AfterCommitHookFailureMode",
            "AggregateRepository",
            "AmbiguousColumnError",
            "BootCheckMode",
            "ChunkBoundary",
            "ColumnDecryptionError",
            "ColumnNaming",
            "CommitIntegrityError",
            "CommitSpansConnectionsError",
            "ConnectionAcquireTimeoutError",
            "ConnectionFailedError",
            "ConnectionLostError",
            "ConnectionSide",
            "ConstraintDeferrability",
            "CrossRequestEntityError",
            "CursorDirectionError",
            "DB",
            "DatabaseBootCheckFailedError",
            "DatabaseClosedError",
            "DatabaseConfigInvalidError",
            "DatabaseConfigMissingError",
            "DatabaseConnection",
            "DatabaseEnvInvalidError",
            "DatabaseError",
            "DatabaseManager",
            "DatabaseNotConfiguredError",
            "DatabaseSsl",
            "DeadlockDetectedError",
            "EmptyResultError",
            "EntityNotFoundError",
            "ForeignKeyAction",
            "IdentityGeneration",
            "ImmutableColumnChangedError",
            "IndexMethod",
            "InvalidCursorError",
            "IsolationLevel",
            "LockNotAvailableError",
            "LockOutsideTransactionError",
            "LockStrength",
            "ManualTransactionOpenError",
            "PoolClosedError",
            "QueryBuildError",
            "QueryExecutionError",
            "RecordNotFoundError",
            "RelationIntegrityError",
            "RepositoryDefinitionError",
            "RowNotPersistedError",
            "SavepointScopeConflictError",
            "SchemaDefinitionError",
            "SerializationFailureError",
            "SessionResetMode",
            "SqlCompilationError",
            "SslMode",
            "StagedWritesPendingError",
            "StaleEntityError",
            "StatementTimeoutError",
            "StreamIdleTimeoutError",
            "TableRepository",
            "TransactionAbortedError",
            "TransactionOptionsInvalidError",
            "TransactionSettledError",
            "TransactionStreamOpenError",
            "UniqueViolationError",
            "UnitOfWorkUnavailableError",
            "UnknownConnectionError",
            "UnrepresentableNumericValueError",
            "UnrepresentableTemporalValueError",
            "UnrestrictedWriteError",
            "UntrackedRowError",
            "UpsertRaceError",
            "WriteOrderCycleError",
            "alias",
            "allOf",
            "and",
            "anyOf",
            "arrayAgg",
            "avg",
            "belongsTo",
            "belongsToMany",
            "bigint",
            "bigserial",
            "boolAnd",
            "boolOr",
            "boolean",
            "bytea",
            "caseWhen",
            "cast",
            "check",
            "citext",
            "coalesce",
            "count",
            "countDistinct",
            "currentDate",
            "date",
            "db",
            "denseRank",
            "doublePrecision",
            "duplicateOf",
            "enumType",
            "excluded",
            "exists",
            "firstValue",
            "foreignId",
            "foreignKey",
            "genRandomUuid",
            "greatest",
            "hasMany",
            "hasOne",
            "idPrimaryKey",
            "index",
            "integer",
            "json",
            "jsonb",
            "jsonbAgg",
            "lag",
            "lastValue",
            "lead",
            "least",
            "max",
            "mergeAction",
            "min",
            "noneOf",
            "not",
            "notExists",
            "now",
            "ntile",
            "nullif",
            "numeric",
            "or",
            "ownsMany",
            "ownsOne",
            "parts",
            "phraseTsQuery",
            "plainTsQuery",
            "random",
            "rank",
            "real",
            "recursive",
            "relations",
            "rowNumber",
            "serial",
            "smallint",
            "softDeletes",
            "sql",
            "stringAgg",
            "sum",
            "table",
            "text",
            "time",
            "timestamp",
            "timestamps",
            "timestamptz",
            "tsHeadline",
            "tsQuery",
            "tsRank",
            "tsRankCd",
            "tsvector",
            "unique",
            "uuid",
            "uuidPrimaryKey",
            "uuidv7",
            "valuesSource",
            "varchar",
            "vector",
            "webSearchTsQuery",
        ]);
    });

    test("the barrel re-exports the SAME classes the framework uses internally — one identity, one prototype chain", () => {
        expect(databaseBarrel.DB).toBe(DB);
        expect(databaseBarrel.db).toBe(db);
        expect(databaseBarrel.DatabaseError).toBe(DatabaseError);

        // A userland `catch (e) { e instanceof DatabaseError }` must
        // match errors thrown by framework internals — identity, not
        // parallel copies of the class.
        expect(new databaseBarrel.EmptyResultError("select 1")).toBeInstanceOf(DatabaseError);
        expect(new databaseBarrel.DatabaseNotConfiguredError()).toBeInstanceOf(databaseBarrel.DatabaseError);
    });

    test("the as-const unions ship with their exact members", () => {
        expect(databaseBarrel.BootCheckMode).toEqual({ Off: "off", Warn: "warn", Require: "require" });
        expect(databaseBarrel.SslMode).toEqual({
            Disable: "disable",
            Require: "require",
            VerifyCa: "verify-ca",
            VerifyFull: "verify-full",
        });
        expect(databaseBarrel.ConnectionSide).toEqual({ Read: "read", Write: "write" });
        expect(databaseBarrel.IsolationLevel).toEqual({
            ReadCommitted: "read committed",
            RepeatableRead: "repeatable read",
            Serializable: "serializable",
        });
        expect(databaseBarrel.AfterCommitHookFailureMode).toEqual({ Log: "log", Throw: "throw" });
        expect(databaseBarrel.SessionResetMode).toEqual({ Auto: "auto", Always: "always", Off: "off" });
        expect(databaseBarrel.LockStrength).toEqual({
            Update: "update",
            NoKeyUpdate: "no key update",
            Share: "share",
            KeyShare: "key share",
        });
        expect(databaseBarrel.ChunkBoundary).toEqual({ Open: "open", Fixed: "fixed" });
        expect(databaseBarrel.ColumnNaming).toEqual({ SnakeCase: "snake-case", AsIs: "as-is" });
        expect(databaseBarrel.ForeignKeyAction).toEqual({
            Cascade: "cascade",
            Restrict: "restrict",
            SetNull: "set null",
            SetDefault: "set default",
            NoAction: "no action",
        });
        expect(databaseBarrel.ConstraintDeferrability).toEqual({
            InitiallyImmediate: "initially immediate",
            InitiallyDeferred: "initially deferred",
        });
        expect(databaseBarrel.IdentityGeneration).toEqual({ Always: "always", ByDefault: "by default" });
        expect(databaseBarrel.IndexMethod).toEqual({ Btree: "btree", Gin: "gin", Gist: "gist", Hash: "hash", Brin: "brin" });
    });

    test("the tagged-template types are nameable from the barrel — and stay type-only, with no constructor leak", () => {
        // Compile-time half (held by `bun run typecheck`): the type-only
        // imports above resolve from the barrel, and the annotations
        // match the surfaces they name — a signature can carry the
        // handle `sql` returns, the identifier `identifier()` returns,
        // and the interpolation domain a template accepts.
        const boundValue: SqlInterpolation = "values bind";
        const readIdentifierName = (identifier: IdentifierFragment): string => identifier.name;
        const consumeHandle = (handle: PendingQuery<{ id: number }>): Promise<readonly { id: number }[]> =>
            handle.then((rows) => rows);

        expect(boundValue).toBe("values bind");
        expect(readIdentifierName).toBeInstanceOf(Function);
        expect(consumeHandle).toBeInstanceOf(Function);

        // Runtime half: type-only exports carry no runtime key, so the
        // constructors stay internal — the shared `FragmentSplicer`
        // recognises identifiers, fragments and handles by `instanceof`,
        // and a userland-constructed instance from a second bundle copy
        // would silently miss its branch. (Expressions and table
        // references take the symbol-keyed splice protocol instead,
        // which needs no constructor.)
        expect("PendingQuery" in databaseBarrel).toBe(false);
        expect("IdentifierFragment" in databaseBarrel).toBe(false);
        expect("SqlInterpolation" in databaseBarrel).toBe(false);
    });

    test("the query-build code union is nameable from the barrel — and stays type-only", () => {
        // Compile-time half (held by `bun run typecheck`): a handler
        // typed against the family's codes can name the union.
        const readBuildCode = (code: DatabaseQueryBuildCode): string => code;

        expect(readBuildCode("database-cursor-direction")).toBe("database-cursor-direction");

        // Runtime half: a type export carries no runtime key.
        expect("DatabaseQueryBuildCode" in databaseBarrel).toBe(false);
    });

    test("the savepoint-scope conflict union is nameable from the barrel — and stays type-only", () => {
        // Compile-time half (held by `bun run typecheck`): code that
        // reads a SavepointScopeConflictError's `conflict` can name it.
        const readConflict = (conflict: SavepointScopeConflict): string => conflict;

        expect(readConflict("outside-open-scope")).toBe("outside-open-scope");

        // Runtime half: a type export carries no runtime key.
        expect("SavepointScopeConflict" in databaseBarrel).toBe(false);
    });

    test("the transaction handle types are nameable from the barrel — and stay type-only, with no constructor leak", () => {
        // Compile-time half (held by `bun run typecheck`): a signature
        // can name what a transaction callback receives and what
        // beginTransaction() returns.
        const readHandleConnection = (transaction: DatabaseTransaction): string => transaction.connectionName;
        const readSettlement = (manualTransaction: ManualDatabaseTransaction): boolean => manualTransaction.isSettled;

        expect(readHandleConnection).toBeInstanceOf(Function);
        expect(readSettlement).toBeInstanceOf(Function);

        // Runtime half: handles always come from the runner — a
        // userland-constructed handle would carry a session-less shell
        // the runner never drives, so the constructors never ship.
        expect("DatabaseTransaction" in databaseBarrel).toBe(false);
        expect("ManualDatabaseTransaction" in databaseBarrel).toBe(false);
    });

    test("the aggregate repository contract is not on this barrel — voltis/application is its one import path", () => {
        // Compile-time half (held by `bun run typecheck`): the import
        // above expects an error, so a barrel that exported the
        // contract would leave its @ts-expect-error unused and fail.
        type ContractNamedHere = ContractOnTheDatabaseBarrel;
        const contractNamedHere: ContractNamedHere | null = null;

        expect(contractNamedHere).toBeNull();

        // Runtime half: an interface carries no runtime key either way.
        expect("AggregateRepositoryContract" in databaseBarrel).toBe(false);
    });

    test("internals stay internal — drivers, pools, compilers, the accessor and the framework module never leak", () => {
        for (const internalName of [
            "PostgresDriver",
            "PgClientAdapter",
            "ConnectionPool",
            "PooledConnection",
            "AcquireQueue",
            "RawSqlCompiler",
            "TaggedSqlCompiler",
            "FragmentSplicer",
            "SPLICE_INTO",
            "SqlLexer",
            "PostgresDialect",
            "ReadWriteRouter",
            "DatabaseRequestState",
            "DatabaseManagerAccessor",
            "setGlobalDatabaseManager",
            "getGlobalDatabaseManager",
            "DatabaseFrameworkModule",
            "DatabaseBootChecker",
            "DatabaseConfigValidator",
            "ConnectionSideConfigMerger",
            "TransactionRunner",
            "TransactionSession",
            "TransactionScope",
            "PostgresQueryGrammar",
            "RowAssembler",
            "RowDecoder",
            "RoutedQueryTarget",
            "SessionQueryTarget",
            "SelectQueryBuilder",
            "NamedQuery",
            "WithClauseBuilder",
            "QueryBuilderFactory",
            "InsertQueryBuilder",
            "InsertColumnsStep",
            "OnConflictArmBuilder",
            "UpdateQueryBuilder",
            "DeleteQueryBuilder",
            "MergeUsingStep",
            "MergeQueryBuilder",
            "MergeArmBuilder",
            "ReturningQuery",
            "TruncateStatement",
            "ValuesSource",
            "SelectionResolver",
            "WriteValueBinder",
            "ResultStream",
            "CursorCodec",
            "KeysetPaginator",
            "KeysetChunker",
            "KeysetPredicate",
            "KeysetProjection",
            "PooledStreamLease",
            "SessionStreamLease",
            "StreamSlot",
            "TimerDelayCeiling",
            "StatementAnnotator",
            "ColumnCipher",
            "EncryptedColumnDefinition",
            "EncryptedColumn",
            "TableConstraintResolver",
            "ConstraintNameFactory",
            "ForeignKeyColumnsStep",
            "SchemaRegistry",
            "SchemaValidator",
            "ColumnOwnership",
        ])
        {
            expect(internalName in databaseBarrel).toBe(false);
        }
    });
});
