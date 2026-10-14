import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { getGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { RepositoryQuery } from "@voltis/modules/Database/Orm/Repositories/RepositoryQuery";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { AppliedInsertedRow } from "@voltis/modules/Database/Orm/Types/AppliedInsertedRow";
import type { ColumnOf } from "@voltis/modules/Database/Orm/Types/ColumnOf";
import type { DuplicateTranslation } from "@voltis/modules/Database/Orm/Types/DuplicateTranslation";
import type { FindOrFailOptions } from "@voltis/modules/Database/Orm/Types/FindOrFailOptions";
import type { KeyFinderOperation } from "@voltis/modules/Database/Orm/Types/KeyFinderOperation";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { RepositoryTimestamps } from "@voltis/modules/Database/Orm/Types/RepositoryTimestamps";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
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
     * Whether a commit stamps the creation and update times: `true` for
     * the conventional `createdAt` / `updatedAt` columns, or an object
     * naming the two columns.
     *
     * TODO: read by the commit's timestamp stamping, which lands with
     * the repository features.
     */
    protected readonly timestamps: RepositoryTimestamps<TableType> = false;

    /**
     * The unique keys whose violation becomes the application's own
     * error, each declared with `duplicateOf()`.
     *
     * TODO: read by the commit's duplicate translation, which lands with
     * aggregate repositories.
     */
    protected readonly duplicates: readonly DuplicateTranslation<EntityType>[] = [];

    /**
     * The column that versions each row for optimistic locking, or
     * `null` for none.
     *
     * TODO: read by the commit's version check, which lands with the
     * repository features.
     */
    protected readonly versionColumn: ColumnOf<TableType> | null = null;

    // A pinned view is an object whose prototype is this repository: it
    // shares every field and method but the pin. These are plain fields,
    // never #private ones, which a view would not carry.
    private pinnedSide: ConnectionSide | null = null;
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
     * The object for this key, or `null` when no row has it. Answers from
     * the request's identity map first, when the request already holds
     * the row.
     */
    public async find(key: RepositoryKey<TableType>): Promise<EntityType | null>
    {
        const lookup = await this.lookUp(key, "find()");

        return lookup.outcome === "found" ? lookup.entity : null;
    }

    /**
     * The object for this key, or the error for none: the per-call
     * `notFound` first, then the repository's `notFoundError()`, whose
     * default is `EntityNotFoundError`.
     */
    public async findOrFail(key: RepositoryKey<TableType>, options: FindOrFailOptions = {}): Promise<EntityType>
    {
        const lookup = await this.lookUp(key, "findOrFail()");

        if (lookup.outcome === "found")
        {
            return lookup.entity;
        }

        throw options.notFound?.() ?? this.notFoundError(key, lookup.statementText);
    }

    /**
     * The objects for these keys in one query, ordered by key. Keys no row
     * has are skipped.
     */
    public async findMany(keys: readonly RepositoryKey<TableType>[]): Promise<readonly EntityType[]>
    {
        if (keys.length === 0)
        {
            return [];
        }

        const recordedKeys = keys.map((key) => this.keyMatcher.keyFromArgument(key, "findMany()"));
        const rows = await this.selectRows()
            .where(this.keyMatcher.whereAnyKey(recordedKeys))
            .orderBy(...this.keyMatcher.orderByKey())
            .get();

        return await this.hydrateRows(rows, "findMany()");
    }

    /** Every row of the table, ordered by key. */
    public async all(): Promise<readonly EntityType[]>
    {
        const rows = await this.selectRows().orderBy(...this.keyMatcher.orderByKey()).get();

        return await this.hydrateRows(rows, "all()");
    }

    /** A query over the table that hands back what the finders do. */
    public query(): RepositoryQuery<TableType, EntityType>
    {
        return new RepositoryQuery(
            this.selectRows(),
            async (rows, operation) => await this.hydrateRows(rows, operation),
            this.tableName
        );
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
     * Stages an object's removal; removing an object that was never
     * inserted only takes back its staged insert.
     */
    public remove(persistedObject: StageableType): void
    {
        getGlobalUnitOfWorkEngine().remove(persistedObject, this.binding);
    }

    /** Takes an object out of the next commit; it stays loaded. */
    public unstage(persistedObject: StageableType): void
    {
        getGlobalUnitOfWorkEngine().unstage(persistedObject);
    }

    /**
     * The error `findOrFail()` throws when nothing matched and the call
     * passed no `notFound`. Override it to throw the application's own
     * error for this repository; `statementText` is the lookup's
     * statement, which the default names.
     */
    protected notFoundError(_key: RepositoryKey<TableType>, statementText: string): Error
    {
        return new EntityNotFoundError(this.tableName, statementText);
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

    /** What the repository hands out for one loaded row. */
    protected abstract materialise(row: DatabaseRow): EntityType;

    /**
     * An object's write shape, which its snapshot and its commit diff are
     * read from.
     */
    protected abstract readWriteShape(persistedObject: object): WriteShape;

    /**
     * Brings an object this repository staged up to date with the row
     * its INSERT returned, keeping any change made to it since the
     * INSERT was planned, and returns what puts it back as it was with
     * the write shape the database now stores.
     */
    protected abstract applyInsertedRow(persistedObject: object, storedRow: DatabaseRow, sentValues: WriteShape): AppliedInsertedRow;

    /**
     * What the repository hands out for loaded rows: tracked by the
     * calling request's unit of work when a scope is live, so a row the
     * request already holds comes back as the object it holds, or
     * untracked outside any scope. Synchronous once the rows are here.
     */
    protected async hydrateRows(rows: readonly DatabaseRow[], operation: RepositoryReadOperation): Promise<readonly EntityType[]>
    {
        const state = getGlobalUnitOfWorkEngine().stateForReading(operation);

        return rows.map((row) => this.hydrateRow(row, state));
    }

    /** The table's name as messages print it. */
    protected get tableName(): string
    {
        return PersistedSubject.tableNameOf(this.table.$definition);
    }

    /** Where this repository's objects are written, built once per repository. */
    protected get binding(): PersistenceBinding
    {
        const root = this.root();

        if (root.bindingMemo === null)
        {
            const keyMatcher = root.keyMatcher;

            root.bindingMemo = {
                mapping: root.persistenceMapping,
                table: root.table.$definition,
                tableReference: root.table,
                readWriteShape: (persistedObject) => root.readWriteShape(persistedObject),
                readKey: (persistedObject) => keyMatcher.readKey(persistedObject),
                changedKeyColumns: (persistedObject, loadedKey) => keyMatcher.changedKeyColumns(persistedObject, loadedKey),
                keyIsDatabaseGenerated: keyMatcher.isDatabaseGenerated,
                whereKey: (key) => keyMatcher.whereKey(key),
                whereAnyKey: (keys) => keyMatcher.whereAnyKey(keys),
                applyInsertedRow: (persistedObject, storedRow, sentValues) => root.applyInsertedRow(persistedObject, storedRow, sentValues),
            };
        }

        return root.bindingMemo;
    }

    private hydrateRow(row: DatabaseRow, state: UnitOfWorkState | null): EntityType
    {
        if (state === null)
        {
            return this.materialise(row);
        }

        const key = this.keyMatcher.readKey(row);

        if (key === null)
        {
            // A table that has the key its declaration names never stores
            // a row without it, so the two disagree.
            const emptyColumns = this.keyMatcher.emptyKeyColumns(row).map((columnPropertyName) => `'${columnPropertyName}'`);

            throw new RepositoryDefinitionError(
                this.repositoryName,
                `a row read from table '${this.tableName}' has no value in its primary-key ` +
                `${emptyColumns.length === 1 ? "column" : "columns"} ${emptyColumns.join(", ")}, so the table in ` +
                `the database does not have the primary key its declaration names. A repository finds and tracks ` +
                `rows by their key: declare the key the table really has, or give the table that key in the database.`
            );
        }

        // The identity map holds one object per mapping, table and key,
        // and this repository's binding names its own, so what it holds
        // here is one of this repository's objects.
        return state.trackLoaded(this.binding, key, () => this.materialise(row)) as EntityType;
    }

    private async lookUp(key: RepositoryKey<TableType>, operation: KeyFinderOperation): Promise<KeyLookup<EntityType>>
    {
        const recordedKey = this.keyMatcher.keyFromArgument(key, operation);
        const state = getGlobalUnitOfWorkEngine().stateForReading(operation);
        const heldObject = state?.identityMap.find(this.binding, recordedKey.normalised) ?? null;

        if (heldObject !== null)
        {
            // Held under this repository's own binding, as hydrateRow() explains.
            return { outcome: "found", entity: heldObject as EntityType };
        }

        const statement = this.selectRows().where(this.keyMatcher.whereKey(recordedKey));
        const row = await statement.first();

        if (row === null)
        {
            return { outcome: "missing", statementText: statement.limit(1).toSql().text };
        }

        const [entity] = await this.hydrateRows([row], operation);

        return { outcome: "found", entity: entity as EntityType };
    }

    /**
     * A select over the table on the repository's connection side. The
     * builder is typed over plain rows: the repository types its own
     * conditions and results, and hydrates every row it reads.
     */
    private selectRows(): SelectQueryBuilder<RepositoryQueryState>
    {
        return this.connection.from(this.table) as unknown as SelectQueryBuilder<RepositoryQueryState>;
    }

    /** The table's connection, or the default one, on the pinned or default side. */
    private get connection(): DatabaseConnection
    {
        const connection = getGlobalDatabaseManager().connection(this.table.$definition.connection ?? undefined);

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
    private get repositoryName(): string
    {
        return readConstructorName(this.root().constructor);
    }

    private get keyMatcher(): PrimaryKeyMatcher
    {
        const root = this.root();

        if (root.keyMatcherMemo === null)
        {
            root.keyMatcherMemo = new PrimaryKeyMatcher(root.table, root.repositoryName);
        }

        return root.keyMatcherMemo;
    }

    private pinnedView(side: ConnectionSide): this
    {
        const root = this.root();
        const heldView = side === ConnectionSide.Read ? root.readView : root.writeView;

        if (heldView !== null)
        {
            // Built below from this repository, so it has this repository's type.
            return heldView as this;
        }

        const view = Object.create(root) as this;
        view.rootRepository = root;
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
