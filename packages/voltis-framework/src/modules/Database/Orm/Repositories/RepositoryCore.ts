import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { getGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { DuplicateTranslator } from "@voltis/modules/Database/Orm/Repositories/Internal/DuplicateTranslator";
import { PersistenceBindingAssembler } from "@voltis/modules/Database/Orm/Repositories/Internal/PersistenceBindingAssembler";
import { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { RepositoryQuery } from "@voltis/modules/Database/Orm/Repositories/RepositoryQuery";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ColumnOf } from "@voltis/modules/Database/Orm/Types/ColumnOf";
import type { DuplicateTranslation } from "@voltis/modules/Database/Orm/Types/DuplicateTranslation";
import type { FindOrFailOptions } from "@voltis/modules/Database/Orm/Types/FindOrFailOptions";
import type { KeyFinderOperation } from "@voltis/modules/Database/Orm/Types/KeyFinderOperation";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
import type { ObjectBinding } from "@voltis/modules/Database/Orm/Types/ObjectBinding";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { RepositoryReader } from "@voltis/modules/Database/Orm/Types/RepositoryReader";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { RepositoryTimestamps } from "@voltis/modules/Database/Orm/Types/RepositoryTimestamps";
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
     * error, each declared with `duplicateOf()`: a commit's write of one
     * of this repository's objects that breaks one throws what its
     * translation returns for that object. Checked against the table's
     * declared unique keys when the repository is first used.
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
        const lookup = await this.lookUp(key, "find()", this.reader());

        return lookup.outcome === "found" ? lookup.entity : null;
    }

    /**
     * The object for this key, or the error for none: the per-call
     * `notFound` first, then the repository's `notFoundError()`, whose
     * default is `EntityNotFoundError`.
     */
    public async findOrFail(key: RepositoryKey<TableType>, options: FindOrFailOptions = {}): Promise<EntityType>
    {
        const lookup = await this.lookUp(key, "findOrFail()", this.reader());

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
        const reader = this.reader();

        if (keys.length === 0)
        {
            return [];
        }

        const recordedKeys = keys.map((key) => this.keyMatcher.keyFromArgument(key, "findMany()"));
        const rows = await this.selectRows()
            .where(this.keyMatcher.whereAnyKey(recordedKeys))
            .orderBy(...this.keyMatcher.orderByKey())
            .get();

        return await reader.hydrate(rows, "findMany()");
    }

    /** Every row of the table, ordered by key. */
    public async all(): Promise<readonly EntityType[]>
    {
        const reader = this.reader();
        const rows = await this.selectRows().orderBy(...this.keyMatcher.orderByKey()).get();

        return await reader.hydrate(rows, "all()");
    }

    /** A query over the table that hands back what the finders do. */
    public query(): RepositoryQuery<TableType, EntityType>
    {
        return new RepositoryQuery(this.selectRows(), this.reader(), this.tableName);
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

    /**
     * How the unit of work reads and updates this repository's objects:
     * the half of the repository's binding that each kind of repository
     * supplies for itself. Built once, the first time the repository is
     * used.
     */
    protected abstract buildObjectBinding(): ObjectBinding;

    /**
     * What the repository hands out for loaded rows: tracked by the
     * calling request's unit of work when a scope is live, so a row the
     * request already holds comes back as the object it holds, or
     * untracked outside any scope. The scope is resolved once every read
     * has returned, so a read that outlives its request is refused.
     */
    protected abstract hydrateRows(rows: readonly DatabaseRow[], operation: RepositoryReadOperation): Promise<readonly EntityType[]>;

    /**
     * How one read hands out what it finds, prepared before it sends any
     * SQL: the repository's objects, hydrated by `hydrateRows()`, and no
     * relations, which a table repository adds. Each finder and query
     * takes its reader when it is called.
     */
    protected reader(): RepositoryReader<EntityType>
    {
        return {
            hydrate: async (rows, operation) => await this.hydrateRows(rows, operation),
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
                root.buildObjectBinding()
            );
        }

        return root.bindingMemo;
    }

    /**
     * The object a loaded row stands for: `build`'s, outside any scope;
     * inside one, the object `state` already holds for the row's key, or
     * — only when it holds none — the one `build` makes now, tracked from
     * then on.
     */
    protected hydrateRow(row: DatabaseRow, state: UnitOfWorkState | null, build: () => EntityType): EntityType
    {
        if (state === null)
        {
            return build();
        }

        const key = this.keyMatcher.requireStoredRowKey(row);

        // The identity map holds one object per mapping, table and key,
        // and this repository's binding names its own, so what it holds
        // here is one of this repository's objects.
        return state.trackLoaded(this.binding, key, build) as EntityType;
    }

    private async lookUp(
        key: RepositoryKey<TableType>,
        operation: KeyFinderOperation,
        reader: RepositoryReader<EntityType>
    ): Promise<KeyLookup<EntityType>>
    {
        const recordedKey = this.keyMatcher.keyFromArgument(key, operation);
        const state = getGlobalUnitOfWorkEngine().stateForReading(operation);
        const heldObject = state?.identityMap.find(this.binding, recordedKey.normalised) ?? null;

        if (heldObject !== null)
        {
            // Held under this repository's own binding, as hydrateRow()
            // explains. The reader still loads its relations onto it, so
            // they are as fresh as on a row read now.
            const [completedObject] = await reader.complete([heldObject as EntityType], operation);

            return { outcome: "found", entity: completedObject as EntityType };
        }

        const statement = this.selectRows().where(this.keyMatcher.whereKey(recordedKey));
        const row = await statement.first();

        if (row === null)
        {
            return { outcome: "missing", statementText: statement.limit(1).toSql().text };
        }

        const [entity] = await reader.hydrate([row], operation);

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
    protected get connection(): DatabaseConnection
    {
        return this.connectionFor(this.table);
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
