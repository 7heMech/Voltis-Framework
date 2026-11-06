import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { SessionQueryTarget } from "@voltis/modules/Database/Transactions/SessionQueryTarget";
import { SingleValueExtractor } from "@voltis/modules/Database/Internal/SingleValueExtractor";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import type { BatchStatement } from "@voltis/modules/Database/Types/BatchStatement";
import type { BatchStatementResult } from "@voltis/modules/Database/Types/BatchStatementResult";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { NamedQueryLike } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { QueryBuilderServices } from "@voltis/modules/Database/Query/Execution/Types/QueryBuilderServices";
import type { QueryParameters } from "@voltis/modules/Database/Types/QueryParameters";
import type { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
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
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { TransactionRunner } from "@voltis/modules/Database/Transactions/TransactionRunner";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { WithClauseBuilder } from "@voltis/modules/Database/Query/Builders/WithClauseBuilder";

type DatabaseTransactionDependencies = {
    readonly session: TransactionSession;
    readonly runner: TransactionRunner;
    readonly rawCompiler: RawSqlCompiler;
    readonly taggedCompiler: TaggedSqlCompiler;

    /** `null` only for a hand-built runner without builder services — the builder verbs then refuse loud. */
    readonly queryBuilderServices: QueryBuilderServices | null;
};

/**
 * The handle a transaction callback receives — the connection's query
 * surface, pinned to the transaction's one physical connection, plus
 * the transaction-only verbs: `savepoint()` scopes and the
 * `afterCommit` / `afterRollback` hooks. Deliberately NO `commit` /
 * `rollback` here: the runner owns settlement on the callback path
 * (return commits, throw rolls back), and the manual escape hatch is
 * the `ManualDatabaseTransaction` subclass — the split is
 * compile-time, not a runtime refusal.
 *
 * Explicit use of the handle is optional inside the callback: `db()`,
 * `DB.*`, and injected connections join the same transaction
 * ambiently. Statements run one-at-a-time in arrival order on the one
 * connection — `Promise.all` inside a callback is legal but
 * serialised. After an inner failure the transaction is aborted and
 * every further statement throws `TransactionAbortedError` carrying
 * the original failure; a spent handle (after commit or rollback)
 * throws `TransactionSettledError` instead — consume lazy tagged
 * queries inside the callback.
 *
 * This class is the facade over the module-internal
 * `TransactionSession`, which owns the live state machine — the
 * exported handle type carries only the userland surface.
 */
export class DatabaseTransaction
{
    protected readonly session: TransactionSession;
    protected readonly runner: TransactionRunner;

    private readonly rawCompiler: RawSqlCompiler;
    private readonly taggedCompiler: TaggedSqlCompiler;

    /** A FIELD, so the handle mirror sees only the builder verbs; `null` refuses them loud. */
    private readonly queryBuilders: QueryBuilderFactory | null;

    public constructor(dependencies: DatabaseTransactionDependencies)
    {
        this.session = dependencies.session;
        this.runner = dependencies.runner;
        this.rawCompiler = dependencies.rawCompiler;
        this.taggedCompiler = dependencies.taggedCompiler;
        this.queryBuilders = dependencies.queryBuilderServices === null
            ? null
            : new QueryBuilderFactory({
                target: new SessionQueryTarget(
                    dependencies.session,
                    (statement: CompiledStatement) => this.executeUserStatement(statement),
                    dependencies.queryBuilderServices.columnCipher
                ),
                services: dependencies.queryBuilderServices,
            });
    }

    /** The connection entry this transaction runs on. */
    public get connectionName(): string
    {
        return this.session.connectionName;
    }

    /**
     * The query builder's read entry on the transaction's connection —
     * `trx.from(users)` runs on the session explicitly, the same
     * machinery `db().from(users)` joins ambiently inside the callback.
     */
    public from<Source extends SourceLike>(source: Source): SelectQueryBuilder<FromState<Source>>
    {
        if (this.queryBuilders === null)
        {
            throw new QueryBuildError("this transaction handle was built without query-builder services, so from() is unavailable on it");
        }

        return this.queryBuilders.from(source);
    }

    /** Heads a statement with CTEs on the transaction's connection. */
    public with<Members extends readonly NamedQueryLike[]>(...named: Members): WithClauseBuilder<Members[number]["$free"]>
    {
        if (this.queryBuilders === null)
        {
            throw new QueryBuildError("this transaction handle was built without query-builder services, so with() is unavailable on it");
        }

        return this.queryBuilders.with(...named);
    }

    /** Rows back. Runs on the transaction's connection. */
    public async select<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        const result = await this.executeUserStatement(this.rawCompiler.compile(sql, parameters));

        return result.rows as readonly Row[];
    }

    /** First row or null. */
    public async selectOne<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<Row | null>
    {
        const rows = await this.select<Row>(sql, parameters);

        return rows.at(0) ?? null;
    }

    /**
     * First column of the first row. Throws `EmptyResultError` over
     * zero rows and `AmbiguousColumnError` when the first column's
     * name recurs in the projection — the connection surface's exact
     * contract.
     */
    public async scalar<Value extends DatabaseValue = DatabaseValue>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<Value>
    {
        const statement = this.rawCompiler.compile(sql, parameters);
        const result = await this.executeUserStatement(statement);

        return SingleValueExtractor.extract<Value>(result, statement.text);
    }

    /** Affected row count. */
    public insert(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The insert builder on the transaction's connection. */
    public insert<Target extends WriteTarget>(target: Target): InsertQueryBuilder<Target>;
    public insert(sqlOrTarget: string | WriteTarget, parameters?: QueryParameters): Promise<number> | InsertQueryBuilder<WriteTarget>
    {
        if (typeof sqlOrTarget === "string")
        {
            return this.runForAffectedCount(sqlOrTarget, parameters);
        }

        if (this.queryBuilders === null)
        {
            throw new QueryBuildError("this transaction handle was built without query-builder services, so insert() is unavailable on it");
        }

        return this.queryBuilders.insert(sqlOrTarget);
    }

    /** Affected row count. */
    public update(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The update builder on the transaction's connection. */
    public update<Target extends WriteTarget>(target: Target): UpdateQueryBuilder<Target, readonly [SourceEntryOf<Target>]>;
    public update(
        sqlOrTarget: string | WriteTarget,
        parameters?: QueryParameters
    ): Promise<number> | UpdateQueryBuilder<WriteTarget, readonly [SourceEntryOf<WriteTarget>]>
    {
        if (typeof sqlOrTarget === "string")
        {
            return this.runForAffectedCount(sqlOrTarget, parameters);
        }

        if (this.queryBuilders === null)
        {
            throw new QueryBuildError("this transaction handle was built without query-builder services, so update() is unavailable on it");
        }

        return this.queryBuilders.update(sqlOrTarget);
    }

    /** Affected row count. */
    public delete(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The delete builder on the transaction's connection. */
    public delete<Target extends WriteTarget>(target: Target): DeleteQueryBuilder<Target, readonly [SourceEntryOf<Target>]>;
    public delete(
        sqlOrTarget: string | WriteTarget,
        parameters?: QueryParameters
    ): Promise<number> | DeleteQueryBuilder<WriteTarget, readonly [SourceEntryOf<WriteTarget>]>
    {
        if (typeof sqlOrTarget === "string")
        {
            return this.runForAffectedCount(sqlOrTarget, parameters);
        }

        if (this.queryBuilders === null)
        {
            throw new QueryBuildError("this transaction handle was built without query-builder services, so delete() is unavailable on it");
        }

        return this.queryBuilders.delete(sqlOrTarget);
    }

    /** The merge builder on the transaction's connection. */
    public merge<Target extends WriteTarget>(target: Target): MergeUsingStep<Target>
    {
        if (this.queryBuilders === null)
        {
            throw new QueryBuildError("this transaction handle was built without query-builder services, so merge() is unavailable on it");
        }

        return this.queryBuilders.merge(target);
    }

    /** `truncate table` on the transaction's connection. */
    public truncate(target: WriteTarget, options: TruncateOptions = {}): TruncateStatement
    {
        if (this.queryBuilders === null)
        {
            throw new QueryBuildError("this transaction handle was built without query-builder services, so truncate() is unavailable on it");
        }

        return this.queryBuilders.truncate(target, options);
    }

    /**
     * Rows back from a write statement — `returning *` appended under
     * the connection surface's exact top-level-clause rules.
     */
    public async insertReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await this.runReturningRows<Row>(sql, parameters);
    }

    /** See `insertReturning` — the update-flavoured spelling. */
    public async updateReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await this.runReturningRows<Row>(sql, parameters);
    }

    /** See `insertReturning` — the delete-flavoured spelling. */
    public async deleteReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await this.runReturningRows<Row>(sql, parameters);
    }

    /**
     * DDL / anything else — transactional DDL is first-class in
     * Postgres, and a rolled-back migration step leaves nothing
     * behind. Count semantics match the connection surface:
     * `number` is a server-reported count, `null` means this
     * statement class reports none.
     */
    public async statement(sql: string, parameters?: QueryParameters): Promise<number | null>
    {
        const result = await this.executeUserStatement(this.rawCompiler.compile(sql, parameters));

        return result.affectedCount;
    }

    /**
     * ESCAPE HATCH — executes text verbatim with NO parameter
     * binding, on the transaction's connection. Everything the
     * connection surface warns about applies, plus one
     * transaction-specific hazard: raw transaction-control text
     * (`commit`, `rollback`, `begin`, savepoint verbs) would settle
     * or restructure the transaction behind the runner's back and is
     * UNSUPPORTED — the framework does not sniff the text to stop
     * you, it simply makes no promise about what the handle believes
     * afterwards. A slow run logs its duration with the text
     * withheld — the text is the one place this path can carry live
     * values.
     */
    public async unsafeRaw(sql: string): Promise<void>
    {
        await this.session.executeRawStatement(sql, { overriddenPinnedSide: null });
    }

    /**
     * Tagged-template SQL — lazy and single-flight, executing on the
     * transaction's connection through its serialised queue. Consume
     * it inside the callback: consumption after settlement throws
     * `TransactionSettledError` rather than silently running outside
     * the transaction it was written in.
     */
    public sql<Row extends DatabaseRow = DatabaseRow>(
        strings: TemplateStringsArray,
        ...values: readonly SqlInterpolation[]
    ): PendingQuery<Row>
    {
        return new PendingQuery<Row>(
            new SqlFragment(strings, values),
            this.taggedCompiler,
            async (statement: CompiledStatement) => await this.executeUserStatement(statement)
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
     * Run a LIST of single statements inside this transaction, as a
     * savepoint scope — the batch keeps its all-or-nothing promise
     * even mid-transaction: if any statement fails, the whole list
     * rolls back to the savepoint and the transaction carries on
     * healthy. Each statement carries its own bound parameters and
     * runs single-statement through the extended protocol; results
     * come back per statement, in order. No options parameter BY
     * DESIGN — a savepoint scope cannot retry or change the
     * transaction's modes, so what cannot be honoured cannot be
     * asked for.
     */
    public async batch(statements: readonly BatchStatement[]): Promise<readonly BatchStatementResult[]>
    {
        if (statements.length === 0)
        {
            // A full batch is a savepoint scope, so the empty one runs
            // the same entry check — on a settled or aborted handle, or
            // from outside an open savepoint scope, it refuses like a
            // full one would, never resolves in silence.
            this.session.assertMayOpenSavepointScope();

            return [];
        }

        const compiledStatements = statements.map(
            ([sql, parameters]) => this.rawCompiler.compile(sql, parameters)
        );

        return await this.savepoint(async () =>
        {
            const statementResults: BatchStatementResult[] = [];

            for (const compiledStatement of compiledStatements)
            {
                const result = await this.executeUserStatement(compiledStatement);

                statementResults.push({ rows: result.rows, affectedCount: result.affectedCount });
            }

            return statementResults;
        });
    }

    /**
     * A deliberate partial-failure boundary — a savepoint scope,
     * never a second `BEGIN`. The work's return value passes
     * through; a throw rolls back to the savepoint and rethrows, and
     * the transaction carries on healthy — the sanctioned
     * catch-and-continue pattern. Scopes nest naturally. There is no
     * options parameter BY DESIGN: a savepoint cannot retry or change
     * isolation, so what cannot be honoured cannot be asked for.
     *
     * Two honesty rules: a class-40 failure (deadlock, serialisation)
     * pierces every scope — Postgres taints the whole transaction, so
     * it propagates to the outermost caller, where `retries` can
     * re-run the unit. And work that swallows its own statement
     * failure inside the scope still exits aborted: the scope rolls
     * back and `savepoint()` throws `TransactionAbortedError`, because
     * returning a value built on rolled-back work would be a lie.
     *
     * Scopes run one at a time. While one is open, only work started
     * inside it may use the transaction — a sibling under
     * `Promise.all` is refused with `SavepointScopeConflictError` — so
     * per-item scopes are awaited in a loop, never all at once.
     */
    public async savepoint<ReturnType>(work: () => Promise<ReturnType>): Promise<ReturnType>
    {
        return await this.runner.runSavepointScope(this.session, work);
    }

    /**
     * Queue work for AFTER the transaction is durably committed and
     * its connection is back in the pool — the sanctioned home for
     * side effects (emails, cache invalidation), and what makes
     * enabling `retries` safe: a failed attempt's queue is discarded,
     * so hooks never run twice. A job needs no hook: queued inside a
     * transaction, it already stands or falls with it. Hooks run sequentially in
     * registration order and are awaited; a failing hook follows the
     * `afterCommitHookFailure` policy. Registered from a savepoint
     * scope, the hook rides the outermost commit — a savepoint
     * release is not durability.
     */
    public afterCommit(hook: TransactionHook): void
    {
        this.session.queueAfterCommitHook(hook);
    }

    /**
     * The mirror for compensation and diagnostics: runs after the
     * physical transaction rolls back and the connection is
     * released. A savepoint scope's rollback fires nothing — the
     * caller that caught the inner error already knows. Failures are
     * always logged and never mask the transaction's own error.
     */
    public afterRollback(hook: TransactionHook): void
    {
        this.session.queueAfterRollbackHook(hook);
    }

    private async runForAffectedCount(sql: string, parameters?: QueryParameters): Promise<number>
    {
        const result = await this.executeUserStatement(this.rawCompiler.compile(sql, parameters));

        // Same contract as the connection surface: a statement class
        // that reports no count means the caller wanted statement().
        return result.affectedCount ?? 0;
    }

    private async runReturningRows<Row extends DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        const statement = this.rawCompiler.compileEnsuringReturningClause(sql, parameters);
        const result = await this.executeUserStatement(statement);

        return result.rows as readonly Row[];
    }

    private async executeUserStatement(statement: CompiledStatement): Promise<DriverQueryResult>
    {
        return await this.session.executeStatement(statement, {
            sqlForLog: statement.text,
            parameterCount: statement.parameters.length,
            overriddenPinnedSide: null,
            guard: "guarded",
            countsTowardStatementTotal: true,
        });
    }
}
