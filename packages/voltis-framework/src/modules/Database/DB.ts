import { getGlobalDatabaseManager, setGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { ConnectionPoolStats } from "@voltis/modules/Database/Types/PoolStats";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { BatchOptions } from "@voltis/modules/Database/Types/BatchOptions";
import type { BatchStatement } from "@voltis/modules/Database/Types/BatchStatement";
import type { BatchStatementResult } from "@voltis/modules/Database/Types/BatchStatementResult";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import type { ManualDatabaseTransaction } from "@voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import type { ManualTransactionOptions, TransactionOptions } from "@voltis/modules/Database/Types/TransactionOptions";
import type { NamedQueryLike } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import type { QueryParameters } from "@voltis/modules/Database/Types/QueryParameters";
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
import type { WithClauseBuilder } from "@voltis/modules/Database/Query/Builders/WithClauseBuilder";

/**
 * Static facade for the database — the `DB.select(...)` /
 * ``DB.sql`...` `` spelling of the same surface `db()` returns. Every
 * static re-reads the bound `DatabaseManager` per call (never caching
 * it) and delegates against the DEFAULT connection;
 * `DB.connection("name")` reaches the others.
 *
 * This is a HYBRID facade: the facade and manager are process-wide
 * singletons (pools honestly are), and everything per-invocation —
 * the sticky read-your-writes flags — lives in the request scope's
 * instance store, resolved per call by the routing layer. Nothing on
 * the facade, the manager, or a connection carries request state, so
 * cross-request leakage is impossible by construction.
 *
 * Bind happens once at boot inside `DatabaseFrameworkModule.register`;
 * tests can rebind via `DB.bind(...)` to inject a stub manager.
 * Userland may also constructor-inject `DatabaseConnection` (the
 * default connection) or `DatabaseManager` — the facade and the
 * injected instances share the same backing objects.
 */
export abstract class DB
{
    public static readonly displayName: string = "DB";

    /** The default connection, or a named one. */
    public static connection(connectionName?: string): DatabaseConnection
    {
        return getGlobalDatabaseManager().connection(connectionName);
    }

    /** The default connection's full surface, pinned to the read side. */
    public static get read(): DatabaseConnection
    {
        return DB.connection().read;
    }

    /** The default connection's full surface, pinned to the write side. */
    public static get write(): DatabaseConnection
    {
        return DB.connection().write;
    }

    /** The query builder's read entry on the default connection: `DB.from(users)`. */
    public static from<Source extends SourceLike>(source: Source): SelectQueryBuilder<FromState<Source>>
    {
        return DB.connection().from(source);
    }

    /** CTEs on the default connection: `DB.with(busy).from(busy)`. */
    public static with<Members extends readonly NamedQueryLike[]>(...named: Members): WithClauseBuilder<Members[number]["$free"]>
    {
        return DB.connection().with(...named);
    }

    public static async select<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await DB.connection().select<Row>(sql, parameters);
    }

    public static async selectOne<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<Row | null>
    {
        return await DB.connection().selectOne<Row>(sql, parameters);
    }

    public static async scalar<Value extends DatabaseValue = DatabaseValue>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<Value>
    {
        return await DB.connection().scalar<Value>(sql, parameters);
    }

    public static insert(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The insert builder on the default connection: `DB.insert(users).values(...)`. */
    public static insert<Target extends WriteTarget>(target: Target): InsertQueryBuilder<Target>;
    public static insert(sqlOrTarget: string | WriteTarget, parameters?: QueryParameters): Promise<number> | InsertQueryBuilder<WriteTarget>
    {
        return typeof sqlOrTarget === "string"
            ? DB.connection().insert(sqlOrTarget, parameters)
            : DB.connection().insert(sqlOrTarget);
    }

    public static update(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The update builder on the default connection: `DB.update(users).set(...).where(...)`. */
    public static update<Target extends WriteTarget>(target: Target): UpdateQueryBuilder<Target, readonly [SourceEntryOf<Target>]>;
    public static update(
        sqlOrTarget: string | WriteTarget,
        parameters?: QueryParameters
    ): Promise<number> | UpdateQueryBuilder<WriteTarget, readonly [SourceEntryOf<WriteTarget>]>
    {
        return typeof sqlOrTarget === "string"
            ? DB.connection().update(sqlOrTarget, parameters)
            : DB.connection().update(sqlOrTarget);
    }

    public static delete(sql: string, parameters?: QueryParameters): Promise<number>;
    /** The delete builder on the default connection: `DB.delete(users).where(...)`. */
    public static delete<Target extends WriteTarget>(target: Target): DeleteQueryBuilder<Target, readonly [SourceEntryOf<Target>]>;
    public static delete(
        sqlOrTarget: string | WriteTarget,
        parameters?: QueryParameters
    ): Promise<number> | DeleteQueryBuilder<WriteTarget, readonly [SourceEntryOf<WriteTarget>]>
    {
        return typeof sqlOrTarget === "string"
            ? DB.connection().delete(sqlOrTarget, parameters)
            : DB.connection().delete(sqlOrTarget);
    }

    /** The merge builder on the default connection: `DB.merge(stock).using(incoming, on)`. */
    public static merge<Target extends WriteTarget>(target: Target): MergeUsingStep<Target>
    {
        return DB.connection().merge(target);
    }

    /** `truncate table` on the default connection. */
    public static truncate(target: WriteTarget, options: TruncateOptions = {}): TruncateStatement
    {
        return DB.connection().truncate(target, options);
    }

    public static async insertReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await DB.connection().insertReturning<Row>(sql, parameters);
    }

    public static async updateReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await DB.connection().updateReturning<Row>(sql, parameters);
    }

    public static async deleteReturning<Row extends DatabaseRow = DatabaseRow>(
        sql: string,
        parameters?: QueryParameters
    ): Promise<readonly Row[]>
    {
        return await DB.connection().deleteReturning<Row>(sql, parameters);
    }

    public static async statement(sql: string, parameters?: QueryParameters): Promise<number | null>
    {
        return await DB.connection().statement(sql, parameters);
    }

    public static async unsafeRaw(sql: string): Promise<void>
    {
        await DB.connection().unsafeRaw(sql);
    }

    /** Tagged-template SQL on the default connection: ``DB.sql`select …` ``. */
    public static sql<Row extends DatabaseRow = DatabaseRow>(
        strings: TemplateStringsArray,
        ...values: readonly SqlInterpolation[]
    ): PendingQuery<Row>
    {
        return DB.connection().sql<Row>(strings, ...values);
    }

    public static identifier(name: string): IdentifierFragment
    {
        return DB.connection().identifier(name);
    }

    /**
     * One database transaction on the default connection — commit on
     * return, rollback on throw, ambient inside the callback. See
     * `DatabaseConnection.transaction` for the full contract.
     */
    public static async transaction<ReturnType>(
        callback: (transaction: DatabaseTransaction) => Promise<ReturnType>,
        options?: TransactionOptions
    ): Promise<ReturnType>
    {
        return await DB.connection().transaction<ReturnType>(callback, options);
    }

    /**
     * The manual escape hatch on the default connection — see
     * `DatabaseConnection.beginTransaction` for the full contract.
     */
    public static async beginTransaction(options?: ManualTransactionOptions): Promise<ManualDatabaseTransaction>
    {
        return await DB.connection().beginTransaction(options);
    }

    /**
     * A statement list on the default connection — atomic by default;
     * see `DatabaseConnection.batch` for the full contract.
     */
    public static async batch(
        statements: readonly BatchStatement[],
        options?: BatchOptions
    ): Promise<readonly BatchStatementResult[]>
    {
        return await DB.connection().batch(statements, options);
    }

    public static stats(): ConnectionPoolStats
    {
        return DB.connection().stats();
    }

    /**
     * Replace the bound manager. The DI-resolved `DatabaseManager` is
     * a singleton — re-binding via this method affects the static
     * facade and `db()` only, not previously-resolved injected
     * references. Use primarily in tests to inject a stub manager.
     */
    public static bind(manager: DatabaseManager): void
    {
        setGlobalDatabaseManager(manager);
    }

    /** The currently bound `DatabaseManager` — the escape hatch. */
    public static current(): DatabaseManager
    {
        return getGlobalDatabaseManager();
    }
}
