import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RoutedQueryTarget } from "@voltis/modules/Database/Internal/RoutedQueryTarget";
import { SingleValueExtractor } from "@voltis/modules/Database/Internal/SingleValueExtractor";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { TransactionOptionsInvalidError } from "@voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { LockOutsideTransactionError } from "@voltis/modules/Database/Errors/LockOutsideTransactionError";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { BatchOptions } from "@voltis/modules/Database/Types/BatchOptions";
import type { BatchStatement } from "@voltis/modules/Database/Types/BatchStatement";
import type { BatchStatementResult } from "@voltis/modules/Database/Types/BatchStatementResult";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import type { ManualDatabaseTransaction } from "@voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import type { ManualTransactionOptions, TransactionOptions } from "@voltis/modules/Database/Types/TransactionOptions";
import type { TransactionRunner } from "@voltis/modules/Database/Transactions/TransactionRunner";
import type { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import type { ConnectionPoolStats } from "@voltis/modules/Database/Types/PoolStats";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { NamedQueryLike } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { QueryBuilderServices } from "@voltis/modules/Database/Query/Execution/Types/QueryBuilderServices";
import type { QueryParameters } from "@voltis/modules/Database/Types/QueryParameters";
import type { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
import type { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { DeleteQueryBuilder } from "@voltis/modules/Database/Query/Builders/DeleteQueryBuilder";
import type { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";
import type { MergeUsingStep } from "@voltis/modules/Database/Query/Builders/MergeUsingStep";
import type { SourceEntryOf, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { TruncateOptions } from "@voltis/modules/Database/Query/Builders/Types/TruncateOptions";
import type { TruncateStatement } from "@voltis/modules/Database/Query/Builders/TruncateStatement";
import type { UpdateQueryBuilder } from "@voltis/modules/Database/Query/Builders/UpdateQueryBuilder";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";
import type { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import type { WithClauseBuilder } from "@voltis/modules/Database/Query/Builders/WithClauseBuilder";

type DatabaseConnectionDependencies = {
    readonly connectionName: string;
    readonly writePool: ConnectionPool;
    readonly readPool: ConnectionPool | null;
    readonly router: ReadWriteRouter;
    readonly rawCompiler: RawSqlCompiler;
    readonly taggedCompiler: TaggedSqlCompiler;
    readonly transactionRunner: TransactionRunner;
    readonly queryBuilderServices: QueryBuilderServices;
    readonly slowQueryThresholdMs: number | null;
    readonly pinnedSide: ConnectionSide | null;
};

/**
 * The public query surface for ONE configured connection entry — what
 * `db()`, the `DB` facade, and constructor injection all hand out.
 *
 * Raw SQL runs through the verb methods with parameter binding in
 * named (`:name` + object) or positional (`$1` + array) mode; tagged
 * templates (`sql`) compile every interpolation to a bind, which is
 * what makes injection impossible by construction; `unsafeRaw()` is
 * the one deliberately unbound escape hatch, named to scare.
 *
 * Routing: an ACTIVE AMBIENT TRANSACTION on this connection outranks
 * everything — statements inside a `transaction()` callback's async
 * graph run on the transaction's one connection, an explicit pin
 * included (announced by a warn-once report: a pinned read escaping
 * to a replica mid-transaction would miss the transaction's own
 * writes). Below that rung the order is unchanged: read-natured
 * verbs go to the read pool when the entry declares one,
 * write-natured verbs and tagged templates to the write pool,
 * `read` / `write` pinned views win, and sticky read-your-writes
 * keeps an invocation's reads on the write side once it has written
 * (see `ReadWriteRouter`). An entry with no read/write split owns a
 * single pool, reported as the write side.
 *
 * Instances are process-wide singletons sharing their pools; nothing
 * per-request lives on them. The pinned views returned by `read` /
 * `write` share this connection's pools, router, and compilers —
 * they differ only in the pinned side.
 */
export class DatabaseConnection
{
    /**
     * What a slow `unsafeRaw` logs in place of its statement text.
     * Every other verb binds its values, so its text is safe to log —
     * `unsafeRaw` is the one path where interpolated values ARE the
     * text, and logging it verbatim would put whatever was spliced in
     * (tokens, PII, credentials) straight into the log stream.
     */
    private static readonly UNSAFE_RAW_SLOW_LOG_TEXT: string = "[unsafeRaw statement — text withheld from logs]";

    private readonly connectionName: string;
    private readonly writePool: ConnectionPool;
    private readonly readPool: ConnectionPool | null;
    private readonly router: ReadWriteRouter;
    private readonly rawCompiler: RawSqlCompiler;
    private readonly taggedCompiler: TaggedSqlCompiler;
    private readonly transactionRunner: TransactionRunner;
    private readonly queryBuilderServices: QueryBuilderServices;
    private readonly slowQueryThresholdMs: number | null;
    private readonly pinnedSide: ConnectionSide | null;

    /**
     * A FIELD, not a method: the builder verbs are the only members
     * the facade and handle sweeps see. Its target is this view's own
     * routed execution — a pinned view's builders carry its pin.
     */
    private readonly queryBuilders: QueryBuilderFactory;

    private readPinnedView: DatabaseConnection | null = null;
    private writePinnedView: DatabaseConnection | null = null;

    public constructor(dependencies: DatabaseConnectionDependencies)
    {
        this.connectionName = dependencies.connectionName;
        this.writePool = dependencies.writePool;
        this.readPool = dependencies.readPool;
        this.router = dependencies.router;
        this.rawCompiler = dependencies.rawCompiler;
        this.taggedCompiler = dependencies.taggedCompiler;
        this.transactionRunner = dependencies.transactionRunner;
        this.queryBuilderServices = dependencies.queryBuilderServices;
        this.slowQueryThresholdMs = dependencies.slowQueryThresholdMs;
        this.pinnedSide = dependencies.pinnedSide;
        this.queryBuilders = new QueryBuilderFactory({
            target: new RoutedQueryTarget({
                connectionName: dependencies.connectionName,
                runRouted: (naturalSide: ConnectionSide, statement: CompiledStatement) => this.runRouted(naturalSide, statement),
                router: dependencies.router,
                pinnedSide: dependencies.pinnedSide,
                poolForSide: (side: ConnectionSide) => this.poolForSide(side),
                annotator: dependencies.queryBuilderServices.annotator,
                cipher: dependencies.queryBuilderServices.columnCipher,
            }),
            services: dependencies.queryBuilderServices,
        });
    }

    /** The full surface, pinned to the read side. */
    public get read(): DatabaseConnection
    {
        this.readPinnedView ??= this.buildPinnedView(ConnectionSide.Read);

        return this.readPinnedView;
    }

    /** The full surface, pinned to the write side. */
    public get write(): DatabaseConnection
    {
        this.writePinnedView ??= this.buildPinnedView(ConnectionSide.Write);

        return this.writePinnedView;
    }

    /**
     * The query builder's read entry: a typed, immutable select over a
     * table reference, an aliased table, a named query or a typed values
     * list. A select routes read unless its `with` clause carries a
     * data-modifying query; a row lock is not a routing nature — the
     * connection running a locking select refuses it outside a
     * transaction, and inside one the select runs on the transaction's
     * session. Inside a `transaction()` callback the terminal joins the
     * transaction ambiently, exactly like the raw verbs.
     */
    public from<Source extends SourceLike>(source: Source): SelectQueryBuilder<FromState<Source>>
    {
        return this.queryBuilders.from(source);
    }

    /** Heads a statement with CTEs — `with(busy).from(busy)`; `with recursive` when any member was declared with `recursive()`. */
    public with<Members extends readonly NamedQueryLike[]>(...named: Members): WithClauseBuilder<Members[number]["$free"]>
    {
        return this.queryBuilders.with(...named);
    }

    /** Rows back. Read-routed. */
    public async select<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        const result = await this.runRouted(ConnectionSide.Read, this.rawCompiler.compile(sql, parameters));

        return result.rows as readonly Row[];
    }

    /** First row or null. Read-routed. */
    public async selectOne<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<Row | null>
    {
        const rows = await this.select<Row>(sql, parameters);

        return rows.at(0) ?? null;
    }

    /**
     * First column of the first row. Read-routed. Throws
     * `EmptyResultError` over zero rows — a read that may
     * legitimately match nothing belongs on `selectOne()` — and
     * `AmbiguousColumnError` when the first column's name recurs in
     * the projection (the collapsed cell is unrecoverable; alias the
     * columns distinctly).
     */
    public async scalar<Value extends DatabaseValue = DatabaseValue>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<Value>
    {
        const statement = this.rawCompiler.compile(sql, parameters);
        const result = await this.runRouted(ConnectionSide.Read, statement);

        return SingleValueExtractor.extract<Value>(result, statement.text);
    }

    /** Affected row count. Write-routed. */
    public insert(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The insert builder over a declared table — `db().insert(users).values(...)` — write-routed like the raw verb. */
    public insert<Target extends WriteTarget>(target: Target): InsertQueryBuilder<Target>;
    public insert(sqlOrTarget: string | WriteTarget, parameters?: QueryParameters): Promise<number> | InsertQueryBuilder<WriteTarget>
    {
        if (typeof sqlOrTarget === "string")
        {
            return this.runWriteForAffectedCount(sqlOrTarget, parameters);
        }

        return this.queryBuilders.insert(sqlOrTarget);
    }

    /** Affected row count. Write-routed. */
    public update(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The update builder over a declared table — `db().update(users).set(...).where(...)` — write-routed like the raw verb. */
    public update<Target extends WriteTarget>(target: Target): UpdateQueryBuilder<Target, readonly [SourceEntryOf<Target>]>;
    public update(
        sqlOrTarget: string | WriteTarget,
        parameters?: QueryParameters
    ): Promise<number> | UpdateQueryBuilder<WriteTarget, readonly [SourceEntryOf<WriteTarget>]>
    {
        if (typeof sqlOrTarget === "string")
        {
            return this.runWriteForAffectedCount(sqlOrTarget, parameters);
        }

        return this.queryBuilders.update(sqlOrTarget);
    }

    /** Affected row count. Write-routed. */
    public delete(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The delete builder over a declared table — `db().delete(users).where(...)` — write-routed like the raw verb. */
    public delete<Target extends WriteTarget>(target: Target): DeleteQueryBuilder<Target, readonly [SourceEntryOf<Target>]>;
    public delete(
        sqlOrTarget: string | WriteTarget,
        parameters?: QueryParameters
    ): Promise<number> | DeleteQueryBuilder<WriteTarget, readonly [SourceEntryOf<WriteTarget>]>
    {
        if (typeof sqlOrTarget === "string")
        {
            return this.runWriteForAffectedCount(sqlOrTarget, parameters);
        }

        return this.queryBuilders.delete(sqlOrTarget);
    }

    /** The merge builder over a declared table — `db().merge(stock).using(incoming, on)` — write-routed. */
    public merge<Target extends WriteTarget>(target: Target): MergeUsingStep<Target>
    {
        return this.queryBuilders.merge(target);
    }

    /** `truncate table` over a declared table — write-routed; the option names are the Postgres keywords. */
    public truncate(target: WriteTarget, options: TruncateOptions = {}): TruncateStatement
    {
        return this.queryBuilders.truncate(target, options);
    }

    /**
     * Rows back from a write statement, correctly WRITE-routed
     * (`select()` would hit a replica). When the statement has no
     * top-level `returning` clause of its own AND its top-level
     * command can carry one, `returning *` is appended — a `returning`
     * inside a CTE body does not count, so CTE-wrapped writes still
     * return their rows, while a select-topped statement (the
     * `with ins as (insert … returning id) select * from ins`
     * read-back idiom) is left untouched: `select` cannot carry the
     * clause and already returns its rows. Write `returning id, …`
     * yourself to narrow the columns.
     */
    public async insertReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await this.runWriteReturningRows<Row>(sql, parameters);
    }

    /** See `insertReturning` — the update-flavoured spelling. */
    public async updateReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await this.runWriteReturningRows<Row>(sql, parameters);
    }

    /** See `insertReturning` — the delete-flavoured spelling. */
    public async deleteReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await this.runWriteReturningRows<Row>(sql, parameters);
    }

    /**
     * DDL / anything else. Write-routed.
     *   number → the server reported an affected count (0 is a genuine zero)
     *   null   → this statement class reports no count (CREATE INDEX, ALTER, …)
     * Absence never encodes meaning: 0 and "not reported" are
     * different answers.
     */
    public async statement(sql: string, parameters?: QueryParameters): Promise<number | null>
    {
        const result = await this.runRouted(ConnectionSide.Write, this.rawCompiler.compile(sql, parameters));

        return result.affectedCount;
    }

    /**
     * ESCAPE HATCH — executes text verbatim with NO parameter
     * binding. Multi-statement scripts allowed (simple query
     * protocol). Write-routed. The name is the warning: anything
     * interpolated into this string is your injection surface. A slow
     * run logs its duration with the text withheld — the text is the
     * one place this path can carry live values.
     */
    public async unsafeRaw(sql: string): Promise<void>
    {
        const ambientSession = TransactionScope.activeSessionFor(this.connectionName);

        if (ambientSession !== null)
        {
            await ambientSession.executeRawStatement(sql, { overriddenPinnedSide: this.pinnedSide });

            return;
        }

        const side = await this.router.resolveSideForOperation(ConnectionSide.Write, this.pinnedSide);
        const pool = this.poolForSide(side);
        const pooledConnection = await pool.acquire();
        const startedAtMs = performance.now();

        // Always-dirty surface: a raw script's session effects are
        // arbitrary and unscannable, and a partial failure may already
        // have applied earlier statements.
        pooledConnection.markSessionDirty();

        try
        {
            await pooledConnection.driverConnection.executeRaw(this.queryBuilderServices.annotator.annotateRawText(sql));
        }
        catch (queryFailure)
        {
            DatabaseConnection.markDeadOnConnectionLoss(pooledConnection, queryFailure);
            throw queryFailure;
        }
        finally
        {
            this.reportSlowQueryIfOverThreshold(
                {
                    sqlForLog: DatabaseConnection.UNSAFE_RAW_SLOW_LOG_TEXT,
                    parameterCount: 0,
                },
                side,
                performance.now() - startedAtMs
            );
            await pool.release(pooledConnection);
        }
    }

    /**
     * Tagged-template SQL — the recommended default. Lazy and
     * single-flight; write-routed unless this view is pinned to the
     * read side (templates are never parsed to guess intent — the
     * `read` pin is three characters).
     */
    public sql<Row extends DatabaseRow = DatabaseRow>(
        strings: TemplateStringsArray,
        ...values: readonly SqlInterpolation[]
    ): PendingQuery<Row>
    {
        // A handle written inside a transaction BINDS to it: the
        // session active at creation is captured, so consuming the
        // handle after that transaction settles throws
        // TransactionSettledError — never silently running the
        // statement outside the span it was written in (a write that
        // survives its transaction's rollback would corrupt quietly).
        // Created outside any transaction, the handle keeps the
        // consumption-time rule and joins whatever is ambient when it
        // is consumed.
        const creationSession = TransactionScope.activeSessionFor(this.connectionName);

        return new PendingQuery<Row>(
            new SqlFragment(strings, values),
            this.taggedCompiler,
            async (statement: CompiledStatement) =>
            {
                if (creationSession !== null)
                {
                    return await creationSession.executeStatement(statement, {
                        sqlForLog: statement.text,
                        parameterCount: statement.parameters.length,
                        overriddenPinnedSide: this.pinnedSide,
                        guard: "guarded",
                        countsTowardStatementTotal: true,
                    });
                }

                return await this.runRouted(ConnectionSide.Write, statement);
            }
        );
    }

    /**
     * A dynamic identifier (column / table name) for tagged
     * templates — escaped through the dialect, never bound as a
     * value and never spliced raw.
     */
    public identifier(name: string): IdentifierFragment
    {
        return new IdentifierFragment(name);
    }

    /**
     * Run `callback` inside ONE database transaction on this
     * connection: one pooled connection for the whole span, `COMMIT`
     * when the callback returns (its value passes through), `ROLLBACK`
     * when it throws (the error propagates unchanged). Inside the
     * callback, `db()`, `DB.*`, and injected connections JOIN the
     * transaction ambiently — no handle threading — and a nested
     * `transaction()` on the same connection composes as a savepoint
     * scope. The options exploit Postgres directly: `isolation` up to
     * serialisable (real SSI), `readOnly` (server-enforced),
     * `deferrable`, transaction-scoped timeouts, and `retries`, which
     * re-runs the whole callback on a class-40 failure (deadlock /
     * serialisation failure) with jittered backoff — side effects
     * belong in `afterCommit` hooks, which is what makes retry safe.
     * A read-pinned view requires `readOnly: true`.
     */
    public async transaction<ReturnType>(
        callback: (transaction: DatabaseTransaction) => Promise<ReturnType>,
        options?: TransactionOptions
    ): Promise<ReturnType>
    {
        return await this.transactionRunner.runCallbackTransaction(callback, options, this.pinnedSide);
    }

    /**
     * The manual escape hatch: `BEGIN` now, hand back a handle whose
     * settlement is caller-owned — `commit()` / `rollback()`, exactly
     * once, every path through user code in `try` / `finally`. Not
     * ambient (statements participate only through the handle),
     * refused while a transaction is already active on this
     * connection, and a handle still open when its request settles is
     * rolled back by the leak net with a warning. Reach for
     * `transaction()` first — this shape exists for flows the
     * callback genuinely cannot express.
     */
    public async beginTransaction(options?: ManualTransactionOptions): Promise<ManualDatabaseTransaction>
    {
        return await this.transactionRunner.beginManualTransaction(options, this.pinnedSide);
    }

    /**
     * Run a LIST of single statements — each with its own bound
     * parameters, each through the extended protocol — in order: the
     * safe replacement for a stacked SQL script. Atomic by default
     * (the whole list is one transaction, and every transaction
     * option applies — a batch is pure statements with no callback to
     * re-run, so `retries` is always safe on one); inside an active
     * transaction an atomic batch composes as a savepoint scope.
     * `atomic: false` is for statements Postgres refuses inside a
     * transaction block (`create index concurrently`, `vacuum`, …):
     * the list runs sequentially on ONE held connection (a temp-table
     * script keeps its session), stops at the first failure, and
     * everything before the failure stays applied. The whole list
     * compiles BEFORE any socket is touched, and the results come
     * back per statement, in order.
     */
    public async batch(
        statements: readonly BatchStatement[],
        options?: BatchOptions
    ): Promise<readonly BatchStatementResult[]>
    {
        // Option validation comes BEFORE the empty-list short-circuit:
        // option validity is data-independent, and a defeated or
        // invalid option resolving in silence on an empty list would
        // ship the bug the first time the list has rows.
        if (options?.atomic === false)
        {
            this.assertNoTransactionOptionsOnNonAtomicBatch(options);

            if (statements.length === 0)
            {
                // The full-list path guards at statement execution —
                // the empty mirror guards here, so a non-atomic
                // batch([]) joining an aborted ambient transaction
                // refuses exactly as batch([row]) would, never
                // resolving [] in silence.
                TransactionScope.activeSessionFor(this.connectionName)?.assertUsableForNewWork();

                return [];
            }

            return await this.runNonAtomicBatch(
                statements.map(([sql, parameters]) => this.rawCompiler.compile(sql, parameters))
            );
        }

        const { atomic: _atomicFlagAlreadyHandled, ...transactionOptions } = options ?? {};

        // The read-pin rule with the BATCH spelling: an atomic batch
        // IS a transaction, so a read-pinned one must declare
        // readOnly: true — but the shared validator's message teaches
        // transaction(), an API this caller never touched. Ambient
        // calls compose as a savepoint scope and begin nothing, so the
        // rule does not apply there.
        if (
            TransactionScope.activeSessionFor(this.connectionName) === null
            && this.pinnedSide === ConnectionSide.Read
            && transactionOptions.readOnly !== true
        )
        {
            throw new TransactionOptionsInvalidError(
                `An atomic batch on the read-pinned view requires readOnly: true — the batch runs as a ` +
                `transaction, and a write-mode transaction on the read side is a lie the server would reject ` +
                `one statement at a time. Declare the mode — db().read.batch(statements, { readOnly: true }) — ` +
                `or drop the transaction with { atomic: false }.`,
                { optionName: "readOnly" }
            );
        }

        if (statements.length === 0)
        {
            this.transactionRunner.validateBatchTransactionOptions(transactionOptions, this.pinnedSide);

            return [];
        }

        const compiledStatements = statements.map(
            ([sql, parameters]) => this.rawCompiler.compile(sql, parameters)
        );

        return await this.transaction(
            async () => await this.runStatementsSequentially(compiledStatements),
            transactionOptions
        );
    }

    /** Live pool counters — one snapshot per side. */
    public stats(): ConnectionPoolStats
    {
        return {
            write: this.writePool.stats(),
            read: this.readPool === null ? null : this.readPool.stats(),
        };
    }

    private buildPinnedView(side: ConnectionSide): DatabaseConnection
    {
        return new DatabaseConnection({
            connectionName: this.connectionName,
            writePool: this.writePool,
            readPool: this.readPool,
            router: this.router,
            rawCompiler: this.rawCompiler,
            taggedCompiler: this.taggedCompiler,
            transactionRunner: this.transactionRunner,
            queryBuilderServices: this.queryBuilderServices,
            slowQueryThresholdMs: this.slowQueryThresholdMs,
            pinnedSide: side,
        });
    }

    private async runWriteForAffectedCount(sql: string, parameters?: QueryParameters): Promise<number>
    {
        const result = await this.runRouted(ConnectionSide.Write, this.rawCompiler.compile(sql, parameters));

        // A genuine INSERT / UPDATE / DELETE always carries a server
        // count. A statement class that reports none means the caller
        // used the wrong verb (reach for statement(), whose contract
        // is number | null) — reported here as 0 so the verb keeps
        // its numeric contract.
        return result.affectedCount ?? 0;
    }

    private async runWriteReturningRows<Row extends DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        const statement = this.rawCompiler.compileEnsuringReturningClause(sql, parameters);
        const result = await this.runRouted(ConnectionSide.Write, statement);

        return result.rows as readonly Row[];
    }

    private async runRouted(naturalSide: ConnectionSide, statement: CompiledStatement): Promise<DriverQueryResult>
    {
        // The routing priority's top rung: an active ambient
        // transaction on this connection claims the statement outright.
        // The router is never consulted (BEGIN already flagged sticky),
        // and an explicit pin is overridden with the session's
        // warn-once report — escaping mid-transaction would read data
        // that ignores the transaction's own writes.
        const ambientSession = TransactionScope.activeSessionFor(this.connectionName);

        if (ambientSession !== null)
        {
            return await ambientSession.executeStatement(statement, {
                sqlForLog: statement.text,
                parameterCount: statement.parameters.length,
                overriddenPinnedSide: this.pinnedSide,
                guard: "guarded",
                countsTowardStatementTotal: true,
            });
        }

        // A lock a builder declared — at the top level or nested in a
        // CTE or a subquery, in its own statement or in a template it
        // was spliced into — is released at statement end outside a
        // transaction and protects nothing: refused here, on the
        // connection that would run it, before any socket is touched.
        // The refusal is also why a locking select needs no write-side
        // nature of its own: the only place such a statement ever runs
        // is its transaction's session.
        if (statement.declaredLock !== undefined)
        {
            throw new LockOutsideTransactionError(this.connectionName, statement.declaredLock.strength);
        }

        const side = await this.router.resolveSideForOperation(naturalSide, this.pinnedSide);

        return await this.runOnSide(side, statement);
    }

    private async runOnSide(side: ConnectionSide, statement: CompiledStatement): Promise<DriverQueryResult>
    {
        const pool = this.poolForSide(side);
        const pooledConnection = await pool.acquire();
        const startedAtMs = performance.now();

        try
        {
            const result = await pooledConnection.driverConnection.execute(this.queryBuilderServices.annotator.annotate(statement));

            // Outside a transaction each statement is its own implicit
            // transaction, so only a SUCCEEDED session-state statement
            // leaves state behind.
            if (statement.dirtiesSessionState === true)
            {
                pooledConnection.markSessionDirty();
            }

            return result;
        }
        catch (queryFailure)
        {
            DatabaseConnection.markDeadOnConnectionLoss(pooledConnection, queryFailure);
            throw queryFailure;
        }
        finally
        {
            this.reportSlowQueryIfOverThreshold(
                {
                    sqlForLog: statement.text,
                    parameterCount: statement.parameters.length,
                },
                side,
                performance.now() - startedAtMs
            );
            await pool.release(pooledConnection);
        }
    }

    /** The atomic batch path — inside the transaction, every statement is claimed ambiently. */
    private async runStatementsSequentially(
        compiledStatements: readonly CompiledStatement[]
    ): Promise<readonly BatchStatementResult[]>
    {
        const statementResults: BatchStatementResult[] = [];

        for (const compiledStatement of compiledStatements)
        {
            const result = await this.runRouted(ConnectionSide.Write, compiledStatement);

            statementResults.push({ rows: result.rows, affectedCount: result.affectedCount });
        }

        return statementResults;
    }

    /**
     * The `atomic: false` path. One connection is held for the whole
     * list — a temp-table script must keep its session — and each
     * statement still runs single-statement through the extended
     * protocol with its own binds and slow-query reporting. The first
     * failure stops the list; everything before it is already applied
     * (that is what non-atomic means), and the thrown error's own
     * statement text identifies where it stopped. Inside an active
     * transaction "non-atomic" has no meaning of its own: the
     * statements join the transaction like every ambient statement,
     * and atomicity is the transaction's.
     */
    private async runNonAtomicBatch(
        compiledStatements: readonly CompiledStatement[]
    ): Promise<readonly BatchStatementResult[]>
    {
        const ambientSession = TransactionScope.activeSessionFor(this.connectionName);

        if (ambientSession !== null)
        {
            return await this.runStatementsSequentially(compiledStatements);
        }

        const side = await this.router.resolveSideForOperation(ConnectionSide.Write, this.pinnedSide);
        const pool = this.poolForSide(side);
        const pooledConnection = await pool.acquire();
        const statementResults: BatchStatementResult[] = [];

        // Always-dirty surface: the non-atomic batch EXISTS for
        // session-state scripts (temp tables, concurrent index builds),
        // and a first-failure stop leaves the earlier statements'
        // effects applied.
        pooledConnection.markSessionDirty();

        try
        {
            for (const compiledStatement of compiledStatements)
            {
                const startedAtMs = performance.now();

                try
                {
                    const result = await pooledConnection.driverConnection.execute(
                        this.queryBuilderServices.annotator.annotate(compiledStatement)
                    );

                    statementResults.push({ rows: result.rows, affectedCount: result.affectedCount });
                }
                catch (statementFailure)
                {
                    DatabaseConnection.markDeadOnConnectionLoss(pooledConnection, statementFailure);
                    throw statementFailure;
                }
                finally
                {
                    this.reportSlowQueryIfOverThreshold(
                        {
                            sqlForLog: compiledStatement.text,
                            parameterCount: compiledStatement.parameters.length,
                        },
                        side,
                        performance.now() - startedAtMs
                    );
                }
            }
        }
        finally
        {
            await pool.release(pooledConnection);
        }

        return statementResults;
    }

    /**
     * `atomic: false` means NO transaction, so a transaction option
     * beside it would be a silently defeated intent — the family the
     * module always refuses loudly instead.
     */
    private assertNoTransactionOptionsOnNonAtomicBatch(options: BatchOptions): void
    {
        const transactionOptionNames = [
            "isolation",
            "readOnly",
            "deferrable",
            "retries",
            "statementTimeoutMs",
            "lockTimeoutMs",
            "idleInTransactionTimeoutMs",
            "afterCommitHookFailure",
        ] as const;

        for (const optionName of transactionOptionNames)
        {
            if (options[optionName] !== undefined)
            {
                throw new TransactionOptionsInvalidError(
                    `Batch option '${optionName}' requires a transaction — it cannot combine with ` +
                    `atomic: false. Run the batch atomically (the default), or drop the option: without ` +
                    `a transaction there is no span for it to apply to.`,
                    { optionName }
                );
            }
        }
    }

    /** A pinned read on an entry with no read side runs on its single pool. */
    private poolForSide(side: ConnectionSide): ConnectionPool
    {
        if (side === ConnectionSide.Read && this.readPool !== null)
        {
            return this.readPool;
        }

        return this.writePool;
    }

    /**
     * A connection-loss failure means this physical connection is
     * unusable; the driver's death event usually marks it first, but
     * marking here too guarantees the release path evicts rather than
     * re-parking a corpse, however the loss surfaced.
     */
    private static markDeadOnConnectionLoss(
        pooledConnection: { readonly state: PooledConnectionState; markDead(error: ConnectionLostError): void },
        queryFailure: unknown
    ): void
    {
        if (queryFailure instanceof ConnectionLostError && pooledConnection.state !== PooledConnectionState.Dead)
        {
            pooledConnection.markDead(queryFailure);
        }
    }

    /**
     * The redaction line: bound statements log their text and the
     * parameter COUNT only — values carry PII, tokens, and passwords.
     * `unsafeRaw` is the one path where the interpolated values ARE
     * the text, so its caller passes {@link UNSAFE_RAW_SLOW_LOG_TEXT}
     * as `sqlForLog` and the real text never reaches the log stream.
     */
    private reportSlowQueryIfOverThreshold(
        loggedStatement: { readonly sqlForLog: string; readonly parameterCount: number },
        side: ConnectionSide,
        durationMs: number
    ): void
    {
        if (this.slowQueryThresholdMs === null || durationMs <= this.slowQueryThresholdMs)
        {
            return;
        }

        log().channel("Database").warn(
            `Slow query on '${this.connectionName}' (${side}): ${Math.round(durationMs)}ms ` +
            `(threshold ${this.slowQueryThresholdMs}ms).`,
            {
                connection: this.connectionName,
                side,
                durationMs: Math.round(durationMs),
                sql: loggedStatement.sqlForLog,
                parameterCount: loggedStatement.parameterCount,
            }
        );
    }
}
