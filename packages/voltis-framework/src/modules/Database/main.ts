// Static facade + helper — primary userland entry points. Same
// backing manager behind both; pick whichever reads better at the
// call site.
export { DB } from "@voltis/modules/Database/DB";
export { db } from "@voltis/modules/Database/Helpers/db";

// Engine — exposed for explicit constructor injection
// (`constructor(private readonly database: DatabaseConnection)` for
// the default connection, or `DatabaseManager` for named ones). The
// facade and the injected instances share the same backing objects,
// so behaviour is identical between the access patterns.
export { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
export { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";

// Config-file helper — `ssl: DatabaseSsl.fromEnv()` wires the
// conventional DB_SSL_* env vars, failing the boot on combinations
// that would otherwise be silent no-ops. Config-load phase only.
export { DatabaseSsl } from "@voltis/modules/Database/Config/DatabaseSsl";

// Repositories — a table repository hands out the table's rows, an
// aggregate repository its aggregate roots with the parts they own; both
// are tracked by the request's unit of work. App code extends them
// through the shared bases, staging with stage() / remove() and writing
// with commit(). parts() / ownsMany() / ownsOne() declare an aggregate's
// parts, and duplicateOf() turns a unique violation into the app's error.
// copyOf() copies a row, or anything read off one, into plain data no
// request owns, to hand on to a cache or past the end of the request.
// A module's repository contract, in its Application/Contracts/, extends
// AggregateRepositoryContract from voltis/application, which every
// AggregateRepository implements.
export { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
export { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
export { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
export { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
export { ownsOne } from "@voltis/modules/Database/Orm/Helpers/ownsOne";
export { duplicateOf } from "@voltis/modules/Database/Orm/Helpers/duplicateOf";
export { copyOf } from "@voltis/modules/Database/Orm/Helpers/copyOf";
export { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
export { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
export { hasOne } from "@voltis/modules/Database/Orm/Helpers/hasOne";
export { hasMany } from "@voltis/modules/Database/Orm/Helpers/hasMany";
export { belongsToMany } from "@voltis/modules/Database/Orm/Helpers/belongsToMany";
export type { RepositoryQuery } from "@voltis/modules/Database/Orm/Repositories/RepositoryQuery";
export type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
export type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
export type { NewRow } from "@voltis/modules/Database/Orm/Types/NewRow";
export type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
export type { FindOrFailOptions } from "@voltis/modules/Database/Orm/Types/FindOrFailOptions";
export type { HandleLoads } from "@voltis/modules/Database/Orm/Types/HandleLoads";
export type { RelationHandleFrom } from "@voltis/modules/Database/Orm/Types/RelationHandleFrom";
export type { WithRelations } from "@voltis/modules/Database/Orm/Types/WithRelations";

// Errors — `DatabaseError` is the family base; catching it via a
// single `{ exceptions: [DatabaseError], handler: ... }` mapping on
// `HttpKernel` covers every database failure mode.
export { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
export { DatabaseConfigMissingError } from "@voltis/modules/Database/Errors/DatabaseConfigMissingError";
export { DatabaseConfigInvalidError } from "@voltis/modules/Database/Errors/DatabaseConfigInvalidError";
export { DatabaseEnvInvalidError } from "@voltis/modules/Database/Errors/DatabaseEnvInvalidError";
export { DatabaseNotConfiguredError } from "@voltis/modules/Database/Errors/DatabaseNotConfiguredError";
export { UnknownConnectionError } from "@voltis/modules/Database/Errors/UnknownConnectionError";
export { DatabaseBootCheckFailedError } from "@voltis/modules/Database/Errors/DatabaseBootCheckFailedError";
export { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
export { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
export { ConnectionAcquireTimeoutError } from "@voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
export { PoolClosedError } from "@voltis/modules/Database/Errors/PoolClosedError";
export { DatabaseClosedError } from "@voltis/modules/Database/Errors/DatabaseClosedError";
export { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
export { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
export { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
export { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
export { EmptyResultError } from "@voltis/modules/Database/Errors/EmptyResultError";
export { AmbiguousColumnError } from "@voltis/modules/Database/Errors/AmbiguousColumnError";
export { UnrepresentableTemporalValueError } from "@voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
export { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
export { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
export { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
export { TransactionOptionsInvalidError } from "@voltis/modules/Database/Errors/TransactionOptionsInvalidError";
export { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";

// Query-builder errors — declaration and build-time refusals, the
// typed timeout conditions (subclasses of `QueryExecutionError`),
// and the stream / pagination failures.
export { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
export { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
export { UnrestrictedWriteError } from "@voltis/modules/Database/Errors/UnrestrictedWriteError";
export { LockOutsideTransactionError } from "@voltis/modules/Database/Errors/LockOutsideTransactionError";
export { StatementTimeoutError } from "@voltis/modules/Database/Errors/StatementTimeoutError";
export { LockNotAvailableError } from "@voltis/modules/Database/Errors/LockNotAvailableError";
export { TransactionStreamOpenError } from "@voltis/modules/Database/Errors/TransactionStreamOpenError";
export { SavepointScopeConflictError } from "@voltis/modules/Database/Errors/SavepointScopeConflictError";
export { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";
export { InvalidCursorError } from "@voltis/modules/Database/Errors/InvalidCursorError";
export { CursorDirectionError } from "@voltis/modules/Database/Errors/CursorDirectionError";
export { StreamIdleTimeoutError } from "@voltis/modules/Database/Errors/StreamIdleTimeoutError";
export { UnrepresentableNumericValueError } from "@voltis/modules/Database/Errors/UnrepresentableNumericValueError";
export { ColumnDecryptionError } from "@voltis/modules/Database/Errors/ColumnDecryptionError";

// Unit-of-work and repository errors — refusals that name tables,
// columns and statement text, never a value an object holds.
export { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
export { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
export { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
export { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
export { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
export { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
export { RowNotPersistedError } from "@voltis/modules/Database/Errors/RowNotPersistedError";
export { UncopyableEntityError } from "@voltis/modules/Database/Errors/UncopyableEntityError";
export { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
export { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
export { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
export { CommitInReadOnlyTransactionError } from "@voltis/modules/Database/Errors/CommitInReadOnlyTransactionError";
export { ManualTransactionOpenError } from "@voltis/modules/Database/Errors/ManualTransactionOpenError";
export { NoCreationSchemaError } from "@voltis/modules/Database/Errors/NoCreationSchemaError";
export { SearchPathSchemaMissingError } from "@voltis/modules/Database/Errors/SearchPathSchemaMissingError";
export { WriteOrderCycleError } from "@voltis/modules/Database/Errors/WriteOrderCycleError";
export { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
export { RelationIntegrityError } from "@voltis/modules/Database/Errors/RelationIntegrityError";
export { UpsertRaceError } from "@voltis/modules/Database/Errors/UpsertRaceError";
export { StagedWritesPendingError } from "@voltis/modules/Database/Errors/StagedWritesPendingError";

// `as const` unions — the value reference and the type alias share
// one name, so a single import binds both.
export { BootCheckMode } from "@voltis/modules/Database/Types/BootCheckMode";
export { SessionResetMode } from "@voltis/modules/Database/Types/SessionResetMode";
export { SslMode } from "@voltis/modules/Database/Types/SslMode";
export { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
export { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";
export { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
export { LockStrength } from "@voltis/modules/Database/Types/LockStrength";
export { ChunkBoundary } from "@voltis/modules/Database/Types/ChunkBoundary";
export { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";
export { ForeignKeyAction } from "@voltis/modules/Database/Types/ForeignKeyAction";
export { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";
export { IdentityGeneration } from "@voltis/modules/Database/Types/IdentityGeneration";
export { IndexMethod } from "@voltis/modules/Database/Types/IndexMethod";

// Schema DSL — `table()` / `alias()` and the column builders. Every
// declaration check runs at module load, never at first query; the
// table reference carries one typed column per property plus the
// `$`-prefixed metadata.
export { table } from "@voltis/modules/Database/Schema/Helpers/table";
export { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
export { valuesSource } from "@voltis/modules/Database/Schema/Helpers/valuesSource";
export { smallint } from "@voltis/modules/Database/Schema/Helpers/smallint";
export { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
export { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
export { real } from "@voltis/modules/Database/Schema/Helpers/real";
export { doublePrecision } from "@voltis/modules/Database/Schema/Helpers/doublePrecision";
export { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
export { bigserial } from "@voltis/modules/Database/Schema/Helpers/bigserial";
export { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
export { text } from "@voltis/modules/Database/Schema/Helpers/text";
export { varchar } from "@voltis/modules/Database/Schema/Helpers/varchar";
export { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
export { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
export { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
export { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
export { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
export { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
export { date } from "@voltis/modules/Database/Schema/Helpers/date";
export { time } from "@voltis/modules/Database/Schema/Helpers/time";
export { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
export { json } from "@voltis/modules/Database/Schema/Helpers/json";
export { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
export { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
export { tsvector } from "@voltis/modules/Database/Schema/Helpers/tsvector";
export { index } from "@voltis/modules/Database/Schema/Helpers/index";
export { unique } from "@voltis/modules/Database/Schema/Helpers/unique";
export { check } from "@voltis/modules/Database/Schema/Helpers/check";
export { foreignKey } from "@voltis/modules/Database/Schema/Helpers/foreignKey";
export { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
export { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
export { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
export { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
export { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";

// Expression helpers — combinators, aggregates, window functions,
// scalar functions, the full-text parsers, the `excluded` /
// `mergeAction` references, and the free `sql` fragment. The free `sql`
// composes into a query and `db().sql` executes — one concept in two
// binding contexts, the receiver being the discriminator.
export { and } from "@voltis/modules/Database/Query/Helpers/and";
export { or } from "@voltis/modules/Database/Query/Helpers/or";
export { not } from "@voltis/modules/Database/Query/Helpers/not";
export { anyOf } from "@voltis/modules/Database/Query/Helpers/anyOf";
export { allOf } from "@voltis/modules/Database/Query/Helpers/allOf";
export { noneOf } from "@voltis/modules/Database/Query/Helpers/noneOf";
export { exists } from "@voltis/modules/Database/Query/Helpers/exists";
export { notExists } from "@voltis/modules/Database/Query/Helpers/notExists";
export { count } from "@voltis/modules/Database/Query/Helpers/count";
export { countDistinct } from "@voltis/modules/Database/Query/Helpers/countDistinct";
export { sum } from "@voltis/modules/Database/Query/Helpers/sum";
export { avg } from "@voltis/modules/Database/Query/Helpers/avg";
export { min } from "@voltis/modules/Database/Query/Helpers/min";
export { max } from "@voltis/modules/Database/Query/Helpers/max";
export { boolAnd } from "@voltis/modules/Database/Query/Helpers/boolAnd";
export { boolOr } from "@voltis/modules/Database/Query/Helpers/boolOr";
export { stringAgg } from "@voltis/modules/Database/Query/Helpers/stringAgg";
export { arrayAgg } from "@voltis/modules/Database/Query/Helpers/arrayAgg";
export { jsonbAgg } from "@voltis/modules/Database/Query/Helpers/jsonbAgg";
export { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
export { nullif } from "@voltis/modules/Database/Query/Helpers/nullif";
export { greatest } from "@voltis/modules/Database/Query/Helpers/greatest";
export { least } from "@voltis/modules/Database/Query/Helpers/least";
export { caseWhen } from "@voltis/modules/Database/Query/Helpers/caseWhen";
export { cast } from "@voltis/modules/Database/Query/Helpers/cast";
export { now } from "@voltis/modules/Database/Query/Helpers/now";
export { currentDate } from "@voltis/modules/Database/Query/Helpers/currentDate";
export { random } from "@voltis/modules/Database/Query/Helpers/random";
export { genRandomUuid } from "@voltis/modules/Database/Query/Helpers/genRandomUuid";
export { uuidv7 } from "@voltis/modules/Database/Query/Helpers/uuidv7";
export { rowNumber } from "@voltis/modules/Database/Query/Helpers/rowNumber";
export { rank } from "@voltis/modules/Database/Query/Helpers/rank";
export { denseRank } from "@voltis/modules/Database/Query/Helpers/denseRank";
export { ntile } from "@voltis/modules/Database/Query/Helpers/ntile";
export { lag } from "@voltis/modules/Database/Query/Helpers/lag";
export { lead } from "@voltis/modules/Database/Query/Helpers/lead";
export { firstValue } from "@voltis/modules/Database/Query/Helpers/firstValue";
export { lastValue } from "@voltis/modules/Database/Query/Helpers/lastValue";
export { tsQuery } from "@voltis/modules/Database/Query/Helpers/tsQuery";
export { plainTsQuery } from "@voltis/modules/Database/Query/Helpers/plainTsQuery";
export { phraseTsQuery } from "@voltis/modules/Database/Query/Helpers/phraseTsQuery";
export { webSearchTsQuery } from "@voltis/modules/Database/Query/Helpers/webSearchTsQuery";
export { tsRank } from "@voltis/modules/Database/Query/Helpers/tsRank";
export { tsRankCd } from "@voltis/modules/Database/Query/Helpers/tsRankCd";
export { tsHeadline } from "@voltis/modules/Database/Query/Helpers/tsHeadline";
export { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
export { mergeAction } from "@voltis/modules/Database/Query/Helpers/mergeAction";
export { sql } from "@voltis/modules/Database/Query/Helpers/sql";

// The query builder's free function: a recursive CTE declared at the
// query, not the verb — `with()` emits `with recursive` when any
// member is one.
export { recursive } from "@voltis/modules/Database/Query/Helpers/recursive";

// Schema and expression types — TYPE-ONLY: userland names what
// `table()` returns (`TableReference`) and what an expression is,
// never constructs either — references come from `table()` /
// `alias()`, expressions from the columns and the helpers.
export type { Table as TableReference } from "@voltis/modules/Database/Schema/Types/Table";
export type { Expression, BooleanExpression, OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
export type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
export type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
export type { InferUpdate } from "@voltis/modules/Database/Schema/Types/InferUpdate";
export type { EncryptedColumnOptions } from "@voltis/modules/Database/Schema/Types/EncryptedColumnOptions";
export type { ReferenceOptions } from "@voltis/modules/Database/Schema/Types/ReferenceOptions";
export type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
export type { IdentityColumnOptions } from "@voltis/modules/Database/Schema/Types/IdentityColumnOptions";
export type { GeneratedColumnOptions } from "@voltis/modules/Database/Schema/Types/GeneratedColumnOptions";
export type { GeneratedExpression } from "@voltis/modules/Database/Schema/Types/GeneratedExpression";
export type { IndexDefinition } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";
export type { UniqueConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/UniqueConstraintDefinition";
export type { CheckConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/CheckConstraintDefinition";
export type { ForeignKeyDefinition } from "@voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
export type { TimestampColumns } from "@voltis/modules/Database/Schema/Types/TimestampColumns";
export type { SoftDeleteColumns } from "@voltis/modules/Database/Schema/Types/SoftDeleteColumns";

// Transaction options — TYPE-ONLY: userland annotates and passes
// plain object literals; the runner validates them at the call site.
export type { TransactionOptions, ManualTransactionOptions } from "@voltis/modules/Database/Types/TransactionOptions";

// Transaction handles — TYPE-ONLY on purpose: userland names what a
// callback receives (`(trx: DatabaseTransaction) => …`) and what
// `beginTransaction()` returns, without gaining the constructors —
// handles always come from the runner, never from `new`.
export type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
export type { ManualDatabaseTransaction } from "@voltis/modules/Database/Transactions/ManualDatabaseTransaction";

// Batch surface — TYPE-ONLY: the statement-list replacement for
// stacked SQL scripts (`db().batch([...])`); every entry binds its
// own parameters and runs single-statement by protocol.
export type { BatchStatement } from "@voltis/modules/Database/Types/BatchStatement";
export type { BatchOptions } from "@voltis/modules/Database/Types/BatchOptions";
export type { BatchStatementResult } from "@voltis/modules/Database/Types/BatchStatementResult";

// Tagged-template surface — TYPE-ONLY on purpose: userland can name
// what `sql` returns (`PendingQuery<Row>`), what `identifier()`
// returns, and what an interpolation accepts, without gaining the
// constructors. Exactly four deliberate paths lead from an
// interpolation to SQL text: an identifier, a nested fragment, an
// unconsumed handle — recognised by the shared `FragmentSplicer` with
// `instanceof` against the framework's own classes, so instances must
// come from `sql` / `identifier()` (a userland-constructed one from a
// second bundle copy would silently miss its branch) — and the
// symbol-keyed splice protocol, by which an expression, a table
// reference, a column set or a builder writes itself, needing no
// constructor at all.
export type { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
export type { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
export type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

// Value / result types
export type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
export type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
export type { QueryParameters, NamedQueryParameters } from "@voltis/modules/Database/Types/QueryParameters";
export type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
export type { PoolStats, ConnectionPoolStats } from "@voltis/modules/Database/Types/PoolStats";
export type { BootCheckReport, BootCheckOutcome, BootCheckStatus } from "@voltis/modules/Database/Types/BootCheckReport";
export type { BootCheckFailureReason } from "@voltis/modules/Database/Errors/DatabaseBootCheckFailedError";
export type { DatabaseShutdownReport } from "@voltis/modules/Database/Types/DatabaseShutdownReport";
export type { DatabaseQueryFailureCode } from "@voltis/modules/Database/Types/DatabaseQueryFailureCode";
export type { DatabaseQueryBuildCode } from "@voltis/modules/Database/Types/DatabaseQueryBuildCode";
export type { SavepointScopeConflict } from "@voltis/modules/Database/Types/SavepointScopeConflict";
export type { DatabaseRecordNotFoundCode } from "@voltis/modules/Database/Types/DatabaseRecordNotFoundCode";
export type { EntityNotFoundOperation } from "@voltis/modules/Database/Types/EntityNotFoundOperation";
export type { UnitOfWorkOperation } from "@voltis/modules/Database/Types/UnitOfWorkOperation";
export type { UpsertOperation } from "@voltis/modules/Database/Types/UpsertOperation";
export type { UnitOfWorkUnavailableReason } from "@voltis/modules/Database/Types/UnitOfWorkUnavailableReason";
export type { UntrackedRowReason } from "@voltis/modules/Database/Types/UntrackedRowReason";
export type { StaleEntityReason } from "@voltis/modules/Database/Types/StaleEntityReason";
export type { RequestOwnedObjectReason } from "@voltis/modules/Database/Types/RequestOwnedObjectReason";
export type { ImmutableColumnKind } from "@voltis/modules/Database/Types/ImmutableColumnKind";
export type { CommitSpansConnectionsReason } from "@voltis/modules/Database/Types/CommitSpansConnectionsDetails";

// Config shape — used for type annotations in `config/database.ts`
export type {
    DatabaseConfigShape,
    DatabaseConnectionConfig,
    ConnectionSideConfig,
    ReadConnectionSideConfig,
    DatabasePoolConfig,
    DatabaseSslConfig,
    CertificateSource,
    DatabaseLoggingConfig,
    DatabaseTransactionsConfig,
    DatabaseAnnotationsConfig,
    DatabaseStreamingConfig,
    DatabaseOrmConfig,
} from "@voltis/modules/Database/Config/DatabaseConfig";

// The query builder's type-only surface — userland names what
// `from()` returns (`SelectQueryBuilder<State>` for a `pipe` scope),
// its state, and the option and plan shapes; the builders are always
// constructed by a connection, a handle or the facade, never by hand.
export type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
export type { QueryState } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
export type { LockOptions } from "@voltis/modules/Database/Query/Builders/Types/LockOptions";
export type { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";
export type { UpdateQueryBuilder } from "@voltis/modules/Database/Query/Builders/UpdateQueryBuilder";
export type { DeleteQueryBuilder } from "@voltis/modules/Database/Query/Builders/DeleteQueryBuilder";
export type { MergeQueryBuilder } from "@voltis/modules/Database/Query/Builders/MergeQueryBuilder";
export type { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
export type { TruncateOptions } from "@voltis/modules/Database/Query/Builders/Types/TruncateOptions";
export type { ExplainOptions } from "@voltis/modules/Database/Query/Execution/Types/ExplainOptions";
export type { ExplainPlan, PlanNode } from "@voltis/modules/Database/Query/Execution/Types/ExplainPlan";

// Streaming, chunking and pagination — TYPE-ONLY: userland names what
// `stream()` returns and annotates the option bags it passes as plain
// object literals. What a page IS — the `Page` / `OffsetPage` classes,
// the branded `Cursor` they carry and the `CursorProtection`
// vocabulary — lives on `voltis/pagination`: one import path.
export type { ResultStream } from "@voltis/modules/Database/Query/Execution/ResultStream";
export type { StreamOptions } from "@voltis/modules/Database/Query/Builders/Types/StreamOptions";
export type { ChunkOptions } from "@voltis/modules/Database/Query/Builders/Types/ChunkOptions";
export type { PaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/PaginateOptions";
export type { RequestPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/RequestPaginateOptions";
export type { OffsetPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/OffsetPaginateOptions";
