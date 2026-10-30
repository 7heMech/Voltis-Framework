import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { getGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { VersionCounter } from "@voltis/modules/Database/Orm/Internal/VersionCounter";
import { DuplicateTranslator } from "@voltis/modules/Database/Orm/Repositories/Internal/DuplicateTranslator";
import { ManagedColumnResolver } from "@voltis/modules/Database/Orm/Repositories/Internal/ManagedColumnResolver";
import { PersistenceBindingAssembler } from "@voltis/modules/Database/Orm/Repositories/Internal/PersistenceBindingAssembler";
import { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { SoftDeleteOptionGuard } from "@voltis/modules/Database/Orm/Repositories/Internal/SoftDeleteOptionGuard";
import { RepositoryQuery } from "@voltis/modules/Database/Orm/Repositories/RepositoryQuery";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { CountableVersion } from "@voltis/modules/Database/Orm/Types/CountableVersion";
import type { DuplicateTranslation } from "@voltis/modules/Database/Orm/Types/DuplicateTranslation";
import type { FindOrFailOptions } from "@voltis/modules/Database/Orm/Types/FindOrFailOptions";
import type { KeyFinderOperation } from "@voltis/modules/Database/Orm/Types/KeyFinderOperation";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
import type { ObjectBinding } from "@voltis/modules/Database/Orm/Types/ObjectBinding";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { RepositoryReader } from "@voltis/modules/Database/Orm/Types/RepositoryReader";
import type { RetiredRowSelection } from "@voltis/modules/Database/Orm/Types/RetiredRowSelection";
import type { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { NoSoftDeletesTable } from "@voltis/modules/Database/Schema/Types/NoSoftDeletesTable";
import type { NoVersionColumnTable } from "@voltis/modules/Database/Schema/Types/NoVersionColumnTable";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";

/** What a key lookup found: the object, or the statement that matched nothing. */
type KeyLookup<EntityType extends object> =
    | { readonly outcome: "found"; readonly entity: EntityType }
    | { readonly outcome: "missing"; readonly statementText: string };

/**
 * The core both repository tiers stand on: the table, the connection
 * it lives on, the finders, the narrowed query view, staging, and the
 * `.read` / `.write` pins. A repository holds no per-request state:
 * only what it works out once from its table declaration (its key
 * matcher, its binding, its pinned views). Every per-request fact lives
 * in the calling request's unit of work, which it reaches through the
 * Database module's slots, as it does its connection, so any lifetime
 * is safe, and a subclass declares a constructor only for dependencies
 * of its own.
 *
 * Reads inside a request scope come back tracked: a row read twice in
 * one request is the same object. Outside any scope they come back
 * untracked, and cannot be staged.
 *
 * On a table with the `softDeletes` option, reads leave retired rows
 * out — `find()` included, which skips a retired object the request
 * holds — and `withTrashed()` / `onlyTrashed()` give a view that
 * includes them, or reads only them; `remove()` retires an object,
 * `restore()` brings it back, and `hardDelete()` deletes it.
 *
 * On a table with the `timestamps` option, commits stamp the creation
 * and update times; on one with the `versionColumn` option, every
 * UPDATE a commit writes moves the version on, a save or a restore
 * requires the version its object was loaded with, `versionOf()` hands
 * a caller an object's version, and `expectVersion()` checks the one
 * they bring back when they save.
 *
 * Every object a repository hands out inside a request belongs to that
 * request: it is usable only there, and refuses a read or a write from
 * another request's scope, or after its own has ended, with
 * `RequestOwnedObjectError`. What a later request needs from one is
 * copied out while its request runs.
 */
export abstract class RepositoryCore<TableType extends AnyTable, EntityType extends object, StageableType extends object>
{
    public static readonly displayName: string = "RepositoryCore";

    /**
     * The table this repository reads and writes. Read lazily, never in
     * the constructor: a subclass's fields are set after this class's
     * constructor has run.
     */
    protected abstract readonly table: TableType;

    /**
     * The unique keys whose violation becomes the application's own
     * error, each declared with `duplicateOf()`: a commit's write of one
     * of this repository's objects that breaks one throws what its
     * translation returns for that object. Checked against the table's
     * declared unique keys when the repository is first used.
     */
    protected readonly duplicates: readonly DuplicateTranslation<EntityType>[] = [];

    // A pinned view is an object whose prototype is this repository: it
    // shares every field and method but the pin. These are plain fields,
    // never #private ones, which a view would not carry.
    private pinnedSide: ConnectionSide | null = null;
    private retiredRows: RetiredRowSelection = "left-out";
    private rootRepository: RepositoryCore<TableType, EntityType, StageableType> | null = null;
    private readView: RepositoryCore<TableType, EntityType, StageableType> | null = null;
    private writeView: RepositoryCore<TableType, EntityType, StageableType> | null = null;
    private keyMatcherMemo: PrimaryKeyMatcher | null = null;
    private bindingMemo: PersistenceBinding | null = null;

    /** This repository, reading from the read side of its connection. */
    public get read(): this
    {
        return this.pinnedView(ConnectionSide.Read);
    }

    /** This repository, reading from the write side of its connection. */
    public get write(): this
    {
        return this.pinnedView(ConnectionSide.Write);
    }

    /**
     * This repository, reading retired rows too, on a table with the
     * `softDeletes` option: its finders, `all()` and `query()` return
     * them, and `find()` answers a retired object the request holds. On
     * a table without the option, nothing changes.
     *
     * ```ts
     * const archived = await this.posts.withTrashed().findOrFail(id);
     * ```
     */
    public withTrashed(): this
    {
        return this.viewReading("included");
    }

    /**
     * This repository, reading only retired rows, on a table with the
     * `softDeletes` option. A compile error on a table declared without
     * it, and refused with `QueryBuildError` should one reach it, since
     * every row of such a table is live.
     */
    public onlyTrashed(this: TableType extends NoSoftDeletesTable ? never : this): this
    {
        // The `this` type refuses a table without the option; a table
        // whose type lost the mark is refused here instead.
        const repository = this as unknown as RepositoryCore<TableType, EntityType, StageableType>;

        SoftDeleteOptionGuard.requireOption(repository.table, "onlyTrashed()");

        return repository.viewReading("only") as this;
    }

    /**
     * The object for this key, or `null` when no row has it. Answers from
     * the request's identity map first, when the request already holds
     * the row — on a table with the `softDeletes` option, unless the
     * object it holds is retired and this view leaves retired rows out.
     * A key the finders do not look up is `null` without a query: one
     * the server cannot read as its column's type, such as an integer
     * out of range or a malformed uuid, and, on an integer, uuid or text
     * key, a cell that is not a string, a number, a bigint or a boolean,
     * such as an array, a `Date` or bytes. A key they look up is sent as
     * written, never rewritten.
     */
    public async find(key: RepositoryKey<TableType>): Promise<EntityType | null>
    {
        const lookup = await this.lookUp(key, "find()", this.prepareRead());

        return lookup.outcome === "found" ? lookup.entity : null;
    }

    /**
     * The object for this key, or the error for none: the per-call
     * `notFound` first, then the repository's `notFoundError()`, whose
     * default is `EntityNotFoundError`. A key the finders do not look up,
     * as `find()` describes, throws the error without a query.
     */
    public async findOrFail(key: RepositoryKey<TableType>, options: FindOrFailOptions = {}): Promise<EntityType>
    {
        const lookup = await this.lookUp(key, "findOrFail()", this.prepareRead());

        if (lookup.outcome === "found")
        {
            return lookup.entity;
        }

        throw options.notFound?.() ?? this.notFoundError(key, lookup.statementText);
    }

    /**
     * The objects for these keys in one query, ordered by key. Keys no row
     * has are skipped, and those the finders do not look up, as `find()`
     * describes, are left out of the query, which is not sent when no key
     * is left.
     */
    public async findMany(keys: readonly RepositoryKey<TableType>[]): Promise<readonly EntityType[]>
    {
        const reader = this.prepareRead();
        const read = getGlobalUnitOfWorkEngine().beginRead("findMany()");

        if (keys.length === 0)
        {
            return [];
        }

        const readableKeys = keys
            .map((key) => this.keyMatcher.keyCellsFromArgument(key, "findMany()"))
            .filter((keyCells) => this.keyMatcher.isReadableKey(keyCells))
            .map((keyCells) => this.keyMatcher.recordedKeyOf(keyCells));

        if (readableKeys.length === 0)
        {
            return [];
        }

        const rows = await this.selectRows()
            .where(this.keyMatcher.whereAnyKey(readableKeys))
            .orderBy(...this.keyMatcher.orderByKey())
            .get();

        return await reader.hydrate(rows, read);
    }

    /** Every row of the table, ordered by key. */
    public async all(): Promise<readonly EntityType[]>
    {
        const reader = this.prepareRead();
        const read = getGlobalUnitOfWorkEngine().beginRead("all()");
        const rows = await this.selectRows().orderBy(...this.keyMatcher.orderByKey()).get();

        return await reader.hydrate(rows, read);
    }

    /** A query over the table that hands back what the finders do. */
    public query(): RepositoryQuery<TableType, EntityType>
    {
        return new RepositoryQuery(this.selectRows(), this.prepareRead(), this.table);
    }

    /**
     * Stages an object for the next commit: an INSERT when it is new, an
     * UPDATE of its changed columns when this request loaded it.
     * Synchronous, with no IO.
     */
    public stage(persistedObject: StageableType): void
    {
        getGlobalUnitOfWorkEngine().stage(persistedObject, this.binding);
    }

    /**
     * Stages an object's removal: its retirement on a table with the
     * `softDeletes` option — its soft-delete column set at commit, its
     * parts left as they are, so `restore()` brings it back whole — or
     * its DELETE on any other. Removing an object that was never
     * inserted only takes back its staged insert.
     */
    public remove(persistedObject: StageableType): void
    {
        getGlobalUnitOfWorkEngine().remove(persistedObject, this.binding);
    }

    /**
     * Stages an object's hard DELETE, on any table — on one with the
     * `softDeletes` option too, where `remove()` retires instead — with
     * an aggregate's parts deleted first. Like every staging call it
     * runs nothing now: the next commit sends the DELETE. Deleting an
     * object that was never inserted only takes back its staged insert.
     */
    public hardDelete(persistedObject: StageableType): void
    {
        getGlobalUnitOfWorkEngine().hardDelete(persistedObject, this.binding);
    }

    /**
     * Stages a retired object's restore, on a table with the
     * `softDeletes` option: the next commit saves it with its soft-delete
     * column cleared, its other changes included. A compile error on a
     * table declared without the option, and refused with
     * `QueryBuildError` should one reach it. Restoring a live object
     * saves it, and restoring one never saved inserts it.
     */
    public restore(this: TableType extends NoSoftDeletesTable ? never : this, persistedObject: StageableType): void
    {
        // As in onlyTrashed(): the `this` type refuses a table without the
        // option, and a table whose type lost the mark is refused here.
        const repository = this as unknown as RepositoryCore<TableType, EntityType, StageableType>;

        SoftDeleteOptionGuard.requireOption(repository.table, "restore()");
        getGlobalUnitOfWorkEngine().restore(persistedObject, repository.binding);
    }

    /**
     * Takes an object out of the next commit; it stays loaded. Refused,
     * as at staging, with `RequestOwnedObjectError` for another request's
     * object, or one whose request has ended, and with
     * `CrossRequestEntityError` for one another unit of work of this
     * request tracks; and, for an object that is staged, with
     * `TransactionSettledError` from work a transaction on its connection
     * started and did not await, once that transaction has begun to
     * settle.
     */
    public unstage(persistedObject: StageableType): void
    {
        getGlobalUnitOfWorkEngine().unstage(persistedObject);
    }

    /**
     * The version this request's unit of work recorded for one of the
     * repository's objects — the one it was loaded with, or the one its
     * last commit moved it to — as its decimal digits. Hand it to the
     * caller with the object, in a response or a form, and take it back
     * with `expectVersion()` when they save: a commit checks only the
     * version its own request loaded, so a change asked for after the
     * caller's view went stale needs the version they saw. An aggregate's
     * entities never see their version, so this is how one reaches a
     * caller.
     *
     * A compile error on a table declared without the `versionColumn`
     * option, and refused with `QueryBuildError` should one reach it; then
     * with `UnitOfWorkUnavailableError` outside a live request scope; with
     * `RequestOwnedObjectError` for another request's object, or one
     * whose request has ended; with `UntrackedRowError` for an object the
     * request holds no record of — a new one before the commit that
     * inserts it, or one a commit deleted — for one of another table,
     * loaded, staged, committed or deleted through a repository of it, or
     * made for it with `make()` (`other-table`), for one it holds through
     * another repository of this table that maps it differently, and for
     * a value read off an object the ORM handed out
     * (`value-of-another-object`); with `CrossRequestEntityError` for one
     * another unit of work of this request tracks; and with
     * `RepositoryDefinitionError` when the database holds no integer in
     * the version column.
     *
     * ```ts
     * const order = await this.orders.findOrFail(id);
     *
     * return context.response.json({ order: OrderResource.make(order), version: this.orders.versionOf(order) });
     * ```
     */
    public versionOf(this: TableType extends NoVersionColumnTable ? never : this, persistedObject: StageableType): string
    {
        // As in onlyTrashed(): the `this` type refuses a table without the
        // option, and a table whose type lost the mark is refused at runtime.
        const repository = this as unknown as RepositoryCore<TableType, EntityType, StageableType>;

        return VersionCounter.digitsOf(repository.recordedVersionOf(persistedObject, "versionOf()"));
    }

    /**
     * Refuses to go on with an object its caller saw at another version
     * than the one this request holds: someone saved it in between, so
     * the change asked for was made against a state that no longer
     * stands. Throws `StaleEntityError`, with the reason
     * `expected-version-mismatch`, at once, before any SQL. When the
     * versions match it returns, and the commit that saves the object
     * checks the version again, against anyone saving in the meantime.
     *
     * `expectedVersion` comes from outside the process — a form field, a
     * request body — so it is checked to be an integer a version column
     * can hold: a number, a bigint, or its decimal digits, inside the
     * range of an `int8`. The two are compared as integers, so `"5"` and
     * `"05"` both meet `5`. Anything else is refused with
     * `QueryBuildError`, which says what kind of value it was and never
     * echoes it. Refused, too, wherever `versionOf()` is.
     *
     * ```ts
     * const order = await this.orders.findOrFail(id);
     *
     * this.orders.expectVersion(order, input.version);
     * order.rename(input.name);
     * this.orders.stage(order);
     * ```
     */
    public expectVersion(
        this: TableType extends NoVersionColumnTable ? never : this,
        persistedObject: StageableType,
        expectedVersion: number | bigint | string
    ): void
    {
        const repository = this as unknown as RepositoryCore<TableType, EntityType, StageableType>;
        const recordedVersion = repository.recordedVersionOf(persistedObject, "expectVersion()");

        if (VersionCounter.isVersion(expectedVersion) === false)
        {
            throw new QueryBuildError(
                `expectVersion() takes the version the caller saw as an integer — a number, a bigint, or its ` +
                `decimal digits — in the range of an int8, and was given ${VersionCounter.describeKind(expectedVersion)}. ` +
                `Validate the caller's version before passing it in.`
            );
        }

        if (VersionCounter.digitsOf(recordedVersion) !== VersionCounter.digitsOf(expectedVersion))
        {
            throw new StaleEntityError(
                "expected-version-mismatch",
                repository.tableName,
                PersistedSubject.entityNameOf(persistedObject, repository.binding.mapping),
                true
            );
        }
    }

    /**
     * The error `findOrFail()` throws when nothing matched and the call
     * passed no `notFound`. Override it to throw the application's own
     * error for this repository; `statementText` is the lookup's
     * statement, which the default names.
     */
    protected notFoundError(_key: RepositoryKey<TableType>, statementText: string): Error
    {
        return new EntityNotFoundError("findOrFail()", this.tableName, statementText);
    }

    /** What this repository's objects are tracked as. */
    protected abstract get persistenceMapping(): PersistenceMapping;

    /**
     * The side reads go to without a pin; `null` routes them as the
     * connection does.
     */
    protected get defaultReadSide(): ConnectionSide | null
    {
        return null;
    }

    /**
     * How the unit of work reads and updates this repository's objects:
     * the half of the repository's binding that each kind of repository
     * supplies for itself. Built once, the first time the repository is
     * used.
     */
    protected abstract buildObjectBinding(): ObjectBinding;

    /**
     * What the repository hands out for loaded rows: tracked through
     * `read` by the calling request's unit of work when a scope is live,
     * so a row the request already holds comes back as the object it
     * holds, or untracked outside any scope. `read` refuses once the
     * scope it began in has ended, so a read that outlives its request
     * is refused rather than tracked.
     */
    protected abstract hydrateRows(rows: readonly DatabaseRow[], read: TrackedRead): Promise<readonly EntityType[]>;

    /**
     * How one read hands out what it finds, prepared before it sends any
     * SQL: the repository's objects, hydrated by `hydrateRows()`, and no
     * relations, which a table repository adds. Each finder and query
     * takes its reader when it is called.
     */
    protected reader(): RepositoryReader<EntityType>
    {
        return {
            hydrate: async (rows, read) => await this.hydrateRows(rows, read),
            complete: (objects) => Promise.resolve(objects),
            withRelations: null,
        };
    }

    /** The table's name as messages print it. */
    protected get tableName(): string
    {
        return PersistedSubject.tableNameOf(this.table.$definition);
    }

    /** Where this repository's objects are written, built once per repository. */
    protected get binding(): PersistenceBinding
    {
        return this.buildBindingOnce();
    }

    /**
     * Prepares one read before it sends any SQL: the repository's binding
     * is built first, so a declaration it refuses — a duplicate
     * translation, an aggregate's parts — is refused before the read,
     * whether or not the read finds rows or runs in a request scope. Then
     * the read's reader.
     */
    private prepareRead(): RepositoryReader<EntityType>
    {
        this.buildBindingOnce();

        return this.reader();
    }

    /**
     * The repository's binding, built the first time it is asked for —
     * which checks the repository's declarations against its table — and
     * the same one after that, on every view.
     */
    private buildBindingOnce(): PersistenceBinding
    {
        const root = this.root();

        if (root.bindingMemo === null)
        {
            root.bindingMemo = PersistenceBindingAssembler.assemble(
                root.table,
                root.persistenceMapping,
                root.keyMatcher,
                DuplicateTranslator.forRepository(
                    root.repositoryName,
                    root.table,
                    root.persistenceMapping,
                    // The translations take this repository's own objects,
                    // which are the only objects the unit of work hands them.
                    root.duplicates as unknown as readonly DuplicateTranslation<object>[]
                ),
                ManagedColumnResolver.forRepository(root.repositoryName, root.table),
                root.buildObjectBinding()
            );
        }

        return root.bindingMemo;
    }

    /**
     * The object a loaded row stands for: `build`'s, outside any scope;
     * inside one, the object `state` already holds for the row's key, or
     * — only when it holds none — the one `build` makes now, tracked from
     * then on. A row with no value in a key column is refused either way:
     * the table in the database does not have the key its declaration
     * names, whether or not the request tracks the row.
     */
    protected hydrateRow(row: DatabaseRow, state: UnitOfWorkState | null, build: () => EntityType): EntityType
    {
        const key = this.keyMatcher.requireStoredRowKey(row);

        if (state === null)
        {
            return build();
        }

        // The identity map holds one object per mapping, table and key,
        // and this repository's binding names its own, so what it holds
        // here is one of this repository's objects.
        return state.trackLoaded(this.binding, key, row, build) as EntityType;
    }

    private async lookUp(
        key: RepositoryKey<TableType>,
        operation: KeyFinderOperation,
        reader: RepositoryReader<EntityType>
    ): Promise<KeyLookup<EntityType>>
    {
        const keyCells = this.keyMatcher.keyCellsFromArgument(key, operation);
        const read = getGlobalUnitOfWorkEngine().beginRead(operation);

        if (this.keyMatcher.isReadableKey(keyCells) === false)
        {
            // A key the server cannot read would fail the statement —
            // inside a transaction, the whole transaction — and a cell
            // that is not a string, a number, a bigint or a boolean, such
            // as an array for an integer key, may have a string form that
            // names a held row, or none at all. So the lookup ends here,
            // before any string form is taken or the identity map is
            // asked, having sent nothing.
            return { outcome: "missing", statementText: this.lookupStatementText(keyCells) };
        }

        const recordedKey = this.keyMatcher.recordedKeyOf(keyCells);
        const heldEntry = read.liveState()?.identityMap.findEntry(this.binding, recordedKey.normalised) ?? null;

        if (heldEntry !== null && this.readsRowRetired(heldEntry.record.isRetired))
        {
            // Held under this repository's own binding, as hydrateRow()
            // explains. The reader still loads its relations onto it, so
            // they are as fresh as on a row read now.
            const [completedObject] = await reader.complete([heldEntry.trackedObject as EntityType], read);

            return { outcome: "found", entity: completedObject as EntityType };
        }

        const statement = this.selectRows().where(this.keyMatcher.whereKey(recordedKey));
        const row = await statement.first();

        if (row === null)
        {
            return { outcome: "missing", statementText: statement.limit(1).toSql().text };
        }

        const [entity] = await reader.hydrate([row], read);

        return { outcome: "found", entity: entity as EntityType };
    }

    /**
     * The text of the statement a lookup by these key cells sends, for
     * the not-found error of a lookup that sent none. The text holds a
     * placeholder for each cell, never its value, and is built over the
     * stand-ins `cellsForStatementText()` gives, so a cell the builder
     * would refuse to bind, or splice as an expression, never reaches
     * it on a key column the judge models.
     */
    private lookupStatementText(keyCells: RecordedKey["cells"]): string
    {
        return this.selectRows()
            .where(this.keyMatcher.whereKey({ cells: this.keyMatcher.cellsForStatementText(keyCells) }))
            .limit(1)
            .toSql()
            .text;
    }

    /**
     * A select over the table on the repository's connection side, with
     * the retired rows this view reads. The builder is typed over plain
     * rows: the repository types its own conditions and results, and
     * hydrates every row it reads.
     */
    private selectRows(): SelectQueryBuilder<RepositoryQueryState>
    {
        const select = this.connection.from(this.table) as unknown as SelectQueryBuilder<RepositoryQueryState>;

        switch (this.retiredRows)
        {
            case "left-out":
                return select;
            case "included":
                return select.withTrashed();
            case "only":
                return select.onlyTrashed();
        }
    }

    /** Whether this view reads a row that is retired, or live, as `isRetired` says. */
    private readsRowRetired(isRetired: boolean): boolean
    {
        switch (this.retiredRows)
        {
            case "left-out":
                return isRetired === false;
            case "included":
                return true;
            case "only":
                return isRetired;
        }
    }

    /** A view of this repository reading `retiredRows`. */
    private viewReading(retiredRows: RetiredRowSelection): this
    {
        const view = this.deriveView();
        view.retiredRows = retiredRows;

        return view;
    }

    /**
     * The version this request's unit of work recorded for an object, for
     * `versionOf()` and `expectVersion()`: the table must declare the
     * `versionColumn` option, the request must hold the object, and the
     * version it recorded must be an integer.
     */
    private recordedVersionOf(persistedObject: StageableType, call: "versionOf()" | "expectVersion()"): CountableVersion
    {
        const version = this.binding.managedColumns.version;

        if (version === null)
        {
            throw new QueryBuildError(
                `${call} reads the version a versioned table's rows hold, and table '${this.tableName}' declares no ` +
                `versionColumn option, so its rows hold none`
            );
        }

        const trackedEntry = getGlobalUnitOfWorkEngine().trackedEntryFor(persistedObject, this.binding, call);

        return VersionCounter.requireVersion(
            trackedEntry.record.snapshot[version.columnPropertyName] ?? null,
            version,
            PersistedSubject.describe(this.tableName, PersistedSubject.entityNameOf(persistedObject, this.binding.mapping))
        );
    }

    /** The table's connection, or the default one, on the pinned or default side. */
    protected get connection(): DatabaseConnection
    {
        return this.connectionFor(this.table);
    }

    /** The name of the connection the table is declared on, or of the default one. */
    protected get connectionName(): string
    {
        return this.table.$definition.connection ?? getGlobalDatabaseManager().defaultConnectionName();
    }

    /**
     * The write side of the table's connection, whatever this view's pin:
     * where a write the repository runs at once goes.
     */
    protected get writeConnection(): DatabaseConnection
    {
        return getGlobalDatabaseManager().connection(this.connectionName).write;
    }

    /**
     * The connection `table` is declared on, or the default one, on the
     * side this repository reads from: its pin, or its default side.
     */
    protected connectionFor(table: AnyTable): DatabaseConnection
    {
        const connection = getGlobalDatabaseManager().connection(table.$definition.connection ?? undefined);

        switch (this.pinnedSide ?? this.defaultReadSide)
        {
            case ConnectionSide.Read:
                return connection.read;
            case ConnectionSide.Write:
                return connection.write;
            case null:
                return connection;
        }
    }

    /** The repository's class name, read in a way minification cannot mangle. */
    protected get repositoryName(): string
    {
        return readConstructorName(this.root().constructor);
    }

    protected get keyMatcher(): PrimaryKeyMatcher
    {
        const root = this.root();

        if (root.keyMatcherMemo === null)
        {
            root.keyMatcherMemo = new PrimaryKeyMatcher(root.table, root.repositoryName);
        }

        return root.keyMatcherMemo;
    }

    /**
     * A view of this repository: an object whose prototype is this one,
     * sharing every field and method, for the caller to change what the
     * view reads — its pin, or the relations it loads.
     */
    protected deriveView(): this
    {
        const view = Object.create(this) as this;
        view.rootRepository = this.root();

        return view;
    }

    /**
     * The repository pinned to `side`. The repository's own pinned views
     * are built once; a view's pinned view is built from that view each
     * time, so it keeps what the view reads, such as its relations.
     */
    private pinnedView(side: ConnectionSide): this
    {
        const root = this.root();

        if (this !== root)
        {
            const view = this.deriveView();
            view.pinnedSide = side;

            return view;
        }

        const heldView = side === ConnectionSide.Read ? root.readView : root.writeView;

        if (heldView !== null)
        {
            // Built below from this repository, so it has this repository's type.
            return heldView as this;
        }

        const view = this.deriveView();
        view.pinnedSide = side;

        if (side === ConnectionSide.Read)
        {
            root.readView = view;
        }
        else
        {
            root.writeView = view;
        }

        return view;
    }

    private root(): RepositoryCore<TableType, EntityType, StageableType>
    {
        return this.rootRepository ?? this;
    }
}
