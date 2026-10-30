import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UpsertRaceError } from "@voltis/modules/Database/Errors/UpsertRaceError";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { DeclaredUniqueKeys } from "@voltis/modules/Database/Orm/Repositories/Internal/DeclaredUniqueKeys";
import type { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import type { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";
import type { OnConflictArmBuilder } from "@voltis/modules/Database/Query/Builders/OnConflictArmBuilder";
import type { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import type { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { and } from "@voltis/modules/Database/Query/Helpers/and";
import { cast } from "@voltis/modules/Database/Query/Helpers/cast";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { or } from "@voltis/modules/Database/Query/Helpers/or";
import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { UpsertOperation } from "@voltis/modules/Database/Types/UpsertOperation";
import { Clock } from "@voltis/modules/DateTime/Clock";

/**
 * A table repository's upserts, which write at once rather than at the
 * next commit: one statement, atomic, joining the transaction open on
 * the table's connection when there is one — a transaction open on
 * another connection only does not take it. Each matches its row by
 * `match`, which must name exactly the columns of one unique key the
 * table declares — a unique constraint, a unique index over plain
 * columns without a `WHERE`, or the primary key — since that key is
 * the INSERT's conflict target.
 *
 * - `firstOrCreate()` inserts the row unless one matches, and writes
 *   nothing to a row that exists.
 * - `updateOrCreate()` inserts the row, or updates the one that
 *   matches with `values`, a retired one included — only when one of
 *   them differs from what it holds. A primary-key value is the new
 *   row's: an update never moves the matching row's key. With nothing
 *   else to write, it is `firstOrCreate()`.
 *
 * A row an upsert leaves alone is read back in a statement of its own,
 * retired or not, since the key covers retired rows too, trying once
 * more if a concurrent transaction removed it in between, then failing
 * with `UpsertRaceError`.
 *
 * On a table with the `timestamps` option an upsert stamps the creation
 * and update times on an INSERT, and the update time on an update,
 * apart from a time `values` sets itself; a versioned table's update
 * moves the version on, unchecked, since an upsert matches by its key
 * and not by a loaded version. A row left alone keeps both. The row an
 * upsert returns is tracked as the repository's reads are: the object
 * the request holds for its key is brought up to date with it, or the
 * row is tracked from now on, and a rollback that undoes the upsert
 * puts that back. Outside any request scope the row comes back
 * untracked.
 *
 * Refused with `QueryBuildError`, before any SQL: a match that is no
 * declared unique key, a match cell holding `null` or `undefined` —
 * NULL never conflicts, so it would always insert — a value column the
 * match names too, an `undefined` value, and a versioned table's
 * version, which only its writes move: one set by hand could let a
 * stale save through.
 * 
 * An open manual handle on this connection in the request's live frames
 * is refused before any SQL with `ManualTransactionOpenError`.
 */
export class RowUpserter
{
    public static readonly displayName: string = "RowUpserter";

    private readonly table: AnyTable;
    private readonly binding: PersistenceBinding;
    private readonly keyMatcher: PrimaryKeyMatcher;
    private readonly connection: DatabaseConnection;
    private readonly connectionName: string;

    /**
     * `connection` is the write side of the table's connection, named
     * `connectionName`, whose transaction an upsert joins.
     */
    public constructor(
        table: AnyTable,
        binding: PersistenceBinding,
        keyMatcher: PrimaryKeyMatcher,
        connection: DatabaseConnection,
        connectionName: string
    )
    {
        this.table = table;
        this.binding = binding;
        this.keyMatcher = keyMatcher;
        this.connection = connection;
        this.connectionName = connectionName;
    }

    /**
     * The row `match` finds, or the one inserted from `match` and
     * `values` when none does.
     */
    public async firstOrCreate(match: WriteShape, values: WriteShape): Promise<object>
    {
        const call = "firstOrCreate()";
        const matchColumnNames = this.requireMatch(match, values, call);

        this.requireNoVersionValue(values, call);

        const insertValues = this.insertValuesOf(match, values, call);
        const insertQuery = this.conflictingInsert(insertValues, matchColumnNames).doNothing().returning() as ReturningQuery<DatabaseRow>;

        return await this.storeOrReadBack(insertQuery, match, matchColumnNames, insertValues, call);
    }

    /**
     * The row inserted from `match` and `values`, or the one `match`
     * finds, updated with `values` when one of them differs from what it
     * holds, and otherwise read back as it is. A primary-key value is the
     * new row's, so an update leaves it out; with nothing else to write to
     * a row that exists, this is `firstOrCreate()`.
     */
    public async updateOrCreate(match: WriteShape, values: WriteShape): Promise<object>
    {
        const call = "updateOrCreate()";
        const matchColumnNames = this.requireMatch(match, values, call);

        this.requireNoVersionValue(values, call);

        const insertValues = this.insertValuesOf(match, values, call);

        // Built first, so the INSERT refuses a column it cannot write —
        // one the table does not declare, or a generated one — before the
        // update reads it.
        const conflictingInsert = this.conflictingInsert(insertValues, matchColumnNames);
        const primaryKey = this.table.$definition.primaryKey;
        const valueColumnNames = Object.keys(values).filter((columnPropertyName) => primaryKey.includes(columnPropertyName) === false);

        if (valueColumnNames.length === 0)
        {
            const insertQuery = conflictingInsert.doNothing().returning() as ReturningQuery<DatabaseRow>;

            return await this.storeOrReadBack(insertQuery, match, matchColumnNames, insertValues, call);
        }

        const assignments = this.updateAssignments(valueColumnNames);
        const changeCondition = this.changeCondition(valueColumnNames);
        const upsertQuery = conflictingInsert
            .doUpdate(changeCondition === null ? { set: assignments as never } : { set: assignments as never, where: changeCondition as never })
            .returning() as ReturningQuery<DatabaseRow>;

        return await this.storeOrReadBack(upsertQuery, match, matchColumnNames, insertValues, call);
    }

    /**
     * Refuses a versioned table's version in `values`. Its writes move
     * the version themselves — an INSERT starts it at the column's
     * default, an update moves it on — and one set by hand could let a
     * stale save through.
     */
    private requireNoVersionValue(values: WriteShape, call: UpsertOperation): void
    {
        const versionPropertyName = this.binding.managedColumns.version?.columnPropertyName ?? null;

        if (versionPropertyName !== null && Object.hasOwn(values, versionPropertyName))
        {
            throw new QueryBuildError(
                `${call} names the version column '${versionPropertyName}' in its values: the repository's commits ` +
                `move the version themselves, and a version set by hand could let a stale save through. Leave it out.`
            );
        }
    }

    /**
     * The INSERT of `insertValues`, its conflict target the match's unique
     * key. The upsert sets its own stamps and version, so the builder
     * adds neither.
     */
    private conflictingInsert(insertValues: WriteShape, matchColumnNames: readonly string[]): OnConflictArmBuilder<AnyTable>
    {
        return this.connection.insert(this.table)
            .values(insertValues as never)
            .onConflict(...(matchColumnNames.map((columnPropertyName) => this.columnOf(columnPropertyName)) as never[]));
    }

    /**
     * Runs an upsert that returns the row it stored, or nothing when it
     * left the matching row alone, and then reads that row back — retired
     * or not, since the key covers retired rows too. Tried once more when
     * a concurrent transaction removed the row in between, then refused
     * with `UpsertRaceError`.
     */
    private async storeOrReadBack(
        upsertQuery: ReturningQuery<DatabaseRow>,
        match: WriteShape,
        matchColumnNames: readonly string[],
        insertValues: WriteShape,
        call: UpsertOperation
    ): Promise<object>
    {
        // Begun before the upsert, so a call made after its scope ended
        // writes nothing.
        const engine = getGlobalUnitOfWorkEngine();
        const read = engine.beginRead(call);
        const session = TransactionScope.activeSessionFor(this.connectionName);

        await engine.requireNoOpenManualTransaction(this.connectionName);

        // A transaction that settled during the guard must not let this
        // upsert escape onto a pooled connection.
        read.liveState();
        session?.assertUsableForNewWork();

        const existingRowQuery = this.connection.from(this.table)
            .withTrashed()
            .where(this.matchCondition(match, matchColumnNames));

        for (let attempt = 0; attempt < 2; attempt += 1)
        {
            const [storedRow] = await this.translatingDuplicates(async () => await upsertQuery.get(), insertValues);

            if (storedRow !== undefined)
            {
                return this.track(storedRow, read);
            }

            const existingRow = (await existingRowQuery.first()) as DatabaseRow | null;

            if (existingRow !== null)
            {
                return this.track(existingRow, read);
            }
        }

        throw new UpsertRaceError(call, PersistedSubject.tableNameOf(this.table.$definition));
    }

    /**
     * What an update of the matching row sets: each value from
     * `excluded`, the update time of a table with the `timestamps` option
     * unless the values set it, and the version of a versioned one moved
     * on, unchecked.
     */
    private updateAssignments(valueColumnNames: readonly string[]): Record<string, unknown>
    {
        const managedColumns = this.binding.managedColumns;
        const assignedColumnNames = [...valueColumnNames];
        const assignments: Record<string, unknown> = {};

        if (managedColumns.updatedAt !== null && assignedColumnNames.includes(managedColumns.updatedAt) === false)
        {
            assignedColumnNames.push(managedColumns.updatedAt);
        }

        for (const columnPropertyName of assignedColumnNames)
        {
            assignments[columnPropertyName] = excluded(this.columnOf(columnPropertyName) as never);
        }

        if (managedColumns.version !== null)
        {
            const versionColumn = this.columnOf(managedColumns.version.columnPropertyName) as NumericExpression<number, string>;

            assignments[managedColumns.version.columnPropertyName] = versionColumn.plus(1);
        }

        return assignments;
    }

    /**
     * The condition under which the matching row is updated: one of the
     * values differs from what the row holds, each compared as Postgres
     * prints it, which is exact for every type — even those whose own
     * equality is looser, such as `citext`, which ignores case, and
     * `numeric`, which ignores scale, or missing, as `json`'s is. So a row
     * already holding every value is left alone: no update time, no
     * version moved on.
     *
     * `null`, so the row is always updated, when a value cannot be
     * compared that way: an encrypted column's, whose stored ciphertext
     * never matches a fresh one, or one whose column declares a
     * collation, which may compare unequal strings as equal.
     */
    private changeCondition(valueColumnNames: readonly string[]): BooleanExpression<string> | null
    {
        const isEveryValueComparable = valueColumnNames.every((columnPropertyName) =>
        {
            const definition = this.table.$definition.column(columnPropertyName).definition;

            return definition.family !== ColumnFamily.Encrypted
                && (definition instanceof TextColumnDefinition && definition.collation !== null) === false;
        });

        if (isEveryValueComparable === false)
        {
            return null;
        }

        return or(...valueColumnNames.map((columnPropertyName) =>
        {
            const column = this.columnOf(columnPropertyName);

            return cast(column, text()).isDistinctFrom(cast(excluded(column as never), text()));
        }));
    }

    /**
     * The match's columns, once they are found to be exactly the columns
     * of one unique key the table declares, each holding a value, and
     * none named by `values` too.
     */
    private requireMatch(match: WriteShape, values: WriteShape, call: UpsertOperation): readonly string[]
    {
        const matchColumnNames = Object.keys(match);
        const usableKeys = DeclaredUniqueKeys.of(this.table).filter((declaredKey) => declaredKey.isPartial === false);

        if (usableKeys.some((declaredKey) => DeclaredUniqueKeys.coversExactly(declaredKey, matchColumnNames)) === false)
        {
            const keyList = usableKeys
                .map((declaredKey) => `(${declaredKey.columnPropertyNames.map((columnPropertyName) => `'${columnPropertyName}'`).join(", ")})`)
                .join(", ");

            throw new QueryBuildError(
                `${call} matches by ${matchColumnNames.length === 0 ? "no column" : matchColumnNames.map((name) => `'${name}'`).join(", ")}, ` +
                `which is not one unique key table '${PersistedSubject.tableNameOf(this.table.$definition)}' declares: match ` +
                `by exactly the columns of one of ${keyList === "" ? "its keys — it declares none" : keyList}. A partial unique ` +
                `index does not count: an upsert's conflict target names columns, never the index's predicate.`
            );
        }

        for (const columnPropertyName of matchColumnNames)
        {
            if (match[columnPropertyName] === null || match[columnPropertyName] === undefined)
            {
                throw new QueryBuildError(
                    `${call} matches column '${columnPropertyName}' against no value: NULL never conflicts with a ` +
                    `unique key, so the row would always be inserted. Match by values.`
                );
            }

            if (Object.hasOwn(values, columnPropertyName))
            {
                throw new QueryBuildError(
                    `${call} names column '${columnPropertyName}' in both its match and its values: the match decides ` +
                    `which row is meant, so name each column once`
                );
            }
        }

        return matchColumnNames;
    }

    /**
     * What the INSERT sends: the match and the values, with the creation
     * and update times of a table with the `timestamps` option, apart
     * from a time the values set themselves. `undefined` is never a value.
     */
    private insertValuesOf(match: WriteShape, values: WriteShape, call: UpsertOperation): WriteShape
    {
        const insertValues: Record<string, DatabaseValue> = { ...match, ...values };
        const managedColumns = this.binding.managedColumns;
        const now = Clock.now();

        for (const [columnPropertyName, value] of Object.entries(insertValues))
        {
            if (value === undefined)
            {
                throw new QueryBuildError(
                    `${call} found column '${columnPropertyName}' undefined, and undefined is never a value: leave it ` +
                    `out to let the column take its default, or set it to null for SQL NULL`
                );
            }
        }

        for (const stampedPropertyName of [managedColumns.createdAt, managedColumns.updatedAt])
        {
            if (stampedPropertyName !== null && Object.hasOwn(insertValues, stampedPropertyName) === false)
            {
                insertValues[stampedPropertyName] = now;
            }
        }

        return insertValues;
    }

    /** The condition the matching row meets: every match column equal to its value. */
    private matchCondition(match: WriteShape, matchColumnNames: readonly string[]): BooleanExpression<string>
    {
        return and(...matchColumnNames.map((columnPropertyName) =>
            // requireMatch() found every match cell holding a value.
            this.columnOf(columnPropertyName).eq(match[columnPropertyName] as NonNullable<DatabaseValue>)
        ));
    }

    /**
     * Runs the upsert, turning a violation of another unique key than the
     * match's into what the repository translates it to: the
     * application's own error, or the violation itself.
     */
    private async translatingDuplicates(upsert: () => Promise<readonly DatabaseRow[]>, insertValues: WriteShape): Promise<readonly DatabaseRow[]>
    {
        try
        {
            return await upsert();
        }
        catch (upsertFailure)
        {
            if (upsertFailure instanceof UniqueViolationError)
            {
                throw this.binding.duplicates.translate(upsertFailure, insertValues, "insert");
            }

            throw upsertFailure;
        }
    }

    /**
     * The row as the repository hands it out: tracked by the calling
     * request's unit of work, refreshing the object it holds for the
     * row's key, with the change journalled when the upsert ran inside a
     * transaction; untracked outside any request scope. A row the
     * database hands back with no value in a key column is refused
     * either way, as a repository's read refuses one.
     */
    private track(storedRow: DatabaseRow, read: TrackedRead): object
    {
        const state = read.liveStateFor(this.binding.table);
        const key = this.keyMatcher.requireStoredRowKey(storedRow);

        if (state === null)
        {
            return storedRow;
        }

        const session = TransactionScope.activeSessionFor(this.connectionName);
        const journal = session === null ? RollbackJournal.forStandingCommit(state) : RollbackJournal.forTransaction(session, state);

        return state.trackStored(this.binding, key, storedRow, journal);
    }

    private columnOf(columnPropertyName: string): Expression<DatabaseValue, string, boolean>
    {
        // A table reference carries one column object per declared
        // property, and the upsert names declared properties.
        return Reflect.get(this.table, columnPropertyName) as Expression<DatabaseValue, string, boolean>;
    }
}
