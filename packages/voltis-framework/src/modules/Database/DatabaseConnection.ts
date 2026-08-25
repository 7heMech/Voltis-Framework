import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { EmptyResultError } from "@voltis/modules/Database/Errors/EmptyResultError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import type { ConnectionPoolStats } from "@voltis/modules/Database/Types/PoolStats";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { QueryParameters } from "@voltis/modules/Database/Types/QueryParameters";
import type { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
import type { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";
import type { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";

type DatabaseConnectionDependencies = {
    readonly connectionName: string;
    readonly writePool: ConnectionPool;
    readonly readPool: ConnectionPool | null;
    readonly router: ReadWriteRouter;
    readonly rawCompiler: RawSqlCompiler;
    readonly taggedCompiler: TaggedSqlCompiler;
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
 * Routing: read-natured verbs go to the read pool when the entry
 * declares one, write-natured verbs and tagged templates to the write
 * pool, `read` / `write` pinned views win over everything, and sticky
 * read-your-writes keeps an invocation's reads on the write side once
 * it has written (see `ReadWriteRouter`). An entry with no read/write
 * split owns a single pool, reported as the write side.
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
    private readonly slowQueryThresholdMs: number | null;
    private readonly pinnedSide: ConnectionSide | null;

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
        this.slowQueryThresholdMs = dependencies.slowQueryThresholdMs;
        this.pinnedSide = dependencies.pinnedSide;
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
     * legitimately match nothing belongs on `selectOne()`.
     */
    public async scalar<Value extends DatabaseValue = DatabaseValue>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<Value>
    {
        const statement = this.rawCompiler.compile(sql, parameters);
        const result = await this.runRouted(ConnectionSide.Read, statement);

        return DatabaseConnection.extractSingleValue<Value>(result, statement.text);
    }

    /** Affected row count. Write-routed. */
    public async insert(sql: string, parameters?: QueryParameters): Promise<number>
    {
        return await this.runWriteReportingCount(sql, parameters);
    }

    /** Affected row count. Write-routed. */
    public async update(sql: string, parameters?: QueryParameters): Promise<number>
    {
        return await this.runWriteReportingCount(sql, parameters);
    }

    /** Affected row count. Write-routed. */
    public async delete(sql: string, parameters?: QueryParameters): Promise<number>
    {
        return await this.runWriteReportingCount(sql, parameters);
    }

    /**
     * Rows back from a write statement, correctly WRITE-routed
     * (`select()` would hit a replica). When the statement has no
     * `returning` clause of its own, `returning *` is appended —
     * write `returning id, …` yourself to narrow the columns.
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
        const side = await this.router.resolveSideForOperation(ConnectionSide.Write, this.pinnedSide);
        const pool = this.poolForSide(side);
        const pooledConnection = await pool.acquire();
        const startedAtMs = performance.now();

        try
        {
            await pooledConnection.driverConnection.executeRaw(sql);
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
        return new PendingQuery<Row>(
            new SqlFragment(strings, values),
            this.taggedCompiler,
            async (statement: CompiledStatement) => await this.runRouted(ConnectionSide.Write, statement)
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
            slowQueryThresholdMs: this.slowQueryThresholdMs,
            pinnedSide: side,
        });
    }

    private async runWriteReportingCount(sql: string, parameters?: QueryParameters): Promise<number>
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
            return await pooledConnection.driverConnection.execute(statement);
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

    private static extractSingleValue<Value extends DatabaseValue>(
        result: DriverQueryResult,
        statementText: string
    ): Value
    {
        const firstRow = result.rows.at(0);

        if (firstRow === undefined)
        {
            throw new EmptyResultError(statementText);
        }

        // The driver-reported projection order is the honest "first
        // column" — object-key enumeration reorders integer-like names
        // (`select "2024", "2023"` enumerates ascending) and would
        // return the wrong cell.
        const firstColumnName = result.columnNames.at(0);

        if (firstColumnName === undefined)
        {
            // A zero-column row cannot yield a value — the same
            // nothing-to-return failure as zero rows.
            throw new EmptyResultError(statementText);
        }

        return firstRow[firstColumnName] as Value;
    }
}
