import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { RowNotPersistedError } from "@voltis/modules/Database/Errors/RowNotPersistedError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { RelationHandle } from "@voltis/modules/Database/Orm/Relations/RelationHandle";
import { RelationLoader } from "@voltis/modules/Database/Orm/Relations/RelationLoader";
import { RelationRequest } from "@voltis/modules/Database/Orm/Relations/RelationRequest";
import { RelationSet } from "@voltis/modules/Database/Orm/Relations/RelationSet";
import { RepositoryCore } from "@voltis/modules/Database/Orm/Repositories/RepositoryCore";
import { RowPersistence } from "@voltis/modules/Database/Orm/Repositories/Internal/RowPersistence";
import { RowUpserter } from "@voltis/modules/Database/Orm/Repositories/Internal/RowUpserter";
import type { RepositoryQuery } from "@voltis/modules/Database/Orm/Repositories/RepositoryQuery";
import type { AnyRelationHandle } from "@voltis/modules/Database/Orm/Types/AnyRelationHandle";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { DefaultLoadsOf } from "@voltis/modules/Database/Orm/Types/DefaultLoadsOf";
import type { HandleLoads } from "@voltis/modules/Database/Orm/Types/HandleLoads";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
import type { NewRow } from "@voltis/modules/Database/Orm/Types/NewRow";
import type { ObjectBinding } from "@voltis/modules/Database/Orm/Types/ObjectBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { RelationHandleFrom } from "@voltis/modules/Database/Orm/Types/RelationHandleFrom";
import type { RepositoryReader } from "@voltis/modules/Database/Orm/Types/RepositoryReader";
import type { RequestedRelation } from "@voltis/modules/Database/Orm/Types/RequestedRelation";
import type { StageableRow } from "@voltis/modules/Database/Orm/Types/StageableRow";
import type { UpsertValuesArgument } from "@voltis/modules/Database/Orm/Types/UpsertValuesArgument";
import type { WithRelations } from "@voltis/modules/Database/Orm/Types/WithRelations";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * A repository organised around its table's rows: it hands out the
 * table's rows, writable, so a row is changed and staged as the same
 * object; its new rows come from `make()`. Every tier-1 path to a table
 * — any table repository over it, and relation loads — tracks the
 * table's rows as one mapping, so a row reaches the same object however
 * it was read.
 *
 * It declares its relations in a `relations` field, made with
 * `relations()`, and loads them with `with()` and `load()`. A
 * `defaultWith` field lists relations every read loads.
 *
 * ```ts
 * export class PostRepository extends TableRepository<typeof posts>
 * {
 *     protected readonly table = posts;
 *
 *     public readonly relations = relations(posts, {
 *         author: belongsTo(users, posts.authorId),
 *     });
 * }
 * ```
 *
 * `RowType` is the row the repository hands out: the table's row, with
 * the relations a view made by `with()` loads.
 */
export abstract class TableRepository<TableType extends AnyTable, RowType extends MutableRow<TableType> = MutableRow<TableType>>
    extends RepositoryCore<TableType, RowType, StageableRow<TableType>>
{
    public static override readonly displayName: string = "TableRepository";

    // The relations a view made by with() loads on every read, beside
    // the repository's defaults; none on the repository itself. A plain
    // field, which a view sets on itself.
    private requestedRelations: readonly AnyRelationHandle[] = [];

    // Worked out on first use rather than in the constructor, since a
    // subclass sets `table` after this constructor has run; `null`
    // until then.
    private defaultedUuidKeyMemo: { readonly keyPropertyName: string | null } | null = null;

    /**
     * A new row: the values given, and a UUIDv7 key when the table's
     * defaulted uuid key was left out. Nothing is written until it is
     * staged and committed; columns the database fills stay absent until
     * then, and `persisted(row)` hands the row back typed in full after.
     * A key the table does not write — a generated column, an unknown
     * property — is a compile error. The row holds a copy of each value,
     * as a value assigned to it is stored, so a document, an array or
     * bytes the caller keeps are not the row's. Inside a request the row
     * is that request's own, usable only there, as a loaded row is.
     */
    public make<Values extends InferInsert<TableType>>(
        values: Values & { readonly [ColumnPropertyName in Exclude<keyof Values, keyof InferInsert<TableType>>]: never }
    ): NewRow<TableType, Values>
    {
        const row: Record<string, unknown> = UnitOfWorkState.copyIn({ ...values });
        const defaultedUuidKeyName = this.defaultedUuidKeyName;

        if (defaultedUuidKeyName !== null && row[defaultedUuidKeyName] === undefined)
        {
            row[defaultedUuidKeyName] = Bun.randomUUIDv7();
        }

        return getGlobalUnitOfWorkEngine().claim(row, null) as NewRow<TableType, Values>;
    }

    /**
     * The same row, typed as the full stored row, once the unit of work
     * holds a record of it: after the commit that inserted it, or for a
     * row a repository loaded in a request. Any other row is refused
     * with `RowNotPersistedError` — one made with `make()` before its
     * commit, or one read with the query builder or outside any request
     * scope — since its stored columns are not known. A row a commit of
     * this request deleted is refused with `UntrackedRowError`
     * (`deleted-by-commit`), since it has none left, and another
     * request's row with its own `RequestOwnedObjectError`.
     */
    public persisted(row: StageableRow<TableType>): MutableRow<TableType>
    {
        const engine = getGlobalUnitOfWorkEngine();

        engine.requireUsableObject(row);

        if (engine.isTracked(row) === false)
        {
            if (engine.wasDeletedByCommit(row))
            {
                throw new UntrackedRowError("deleted-by-commit", this.tableName, null);
            }

            throw new RowNotPersistedError(this.tableName);
        }

        // A row the unit of work holds a record of carries every stored
        // column, so the cast is honest: a repository reads rows in full,
        // and a committed insert is recorded only once refreshed from what
        // the INSERT returned.
        return row as MutableRow<TableType>;
    }

    /**
     * The row `match` finds, or one inserted from `match` and `values`
     * when none does — written at once, not at the next commit, and
     * joining the transaction open on the table's connection, if any.
     * `match` names exactly the columns of one unique key the table
     * declares, and the row it finds may be retired: the key covers
     * retired rows too. Nothing is written to a row that exists. A
     * concurrent transaction that removes the matching row between the
     * INSERT and the read is retried once, then refused with
     * `UpsertRaceError`. A versioned table's version is its writes' to
     * move, so `values` may not name it.
     *
     * The row comes back tracked: the object the request holds for its
     * key is brought up to date with it, or the row is tracked from now
     * on.
     *
     * ```ts
     * const tag = await this.tags.firstOrCreate({ name: "news" }, { colour: "blue" });
     * ```
     */
    public async firstOrCreate<Match extends Partial<InferInsert<TableType>>>(
        match: Match & { readonly [ColumnPropertyName in Exclude<keyof Match, keyof InferInsert<TableType>>]: never },
        ...values: UpsertValuesArgument<Omit<InferInsert<TableType>, keyof Match>>
    ): Promise<MutableRow<TableType>>
    {
        const [givenValues = {}] = values;

        // A row of this repository's table, read in full.
        return await this.upserter().firstOrCreate(match as WriteShape, givenValues as WriteShape) as MutableRow<TableType>;
    }

    /**
     * The row inserted from `match` and `values`, or the one `match`
     * finds, updated with `values` — a retired one included — written at
     * once, not at the next commit, and joining the transaction open on
     * the table's connection, if any. `match` names exactly the columns
     * of one unique key the table declares.
     *
     * The update happens only when one of the values differs from what
     * the row holds — always, when a value is an encrypted column's or
     * one declaring a collation, which cannot be compared exactly. A row
     * already holding them all is left alone and read back. A primary-key
     * value is the new row's, so an update never moves the matching row's
     * key, and with nothing else to write this is `firstOrCreate()`. A
     * versioned table's version is its writes' to move, so `values` may
     * not name it. On a table with the `timestamps` option the update
     * stamps the update time, and on a versioned one it moves the version
     * on, unchecked; a row left alone keeps both. The row comes back
     * tracked, as `firstOrCreate()`'s does.
     *
     * ```ts
     * const subscriber = await this.subscribers.updateOrCreate({ email }, { name, plan: "free" });
     * ```
     */
    public async updateOrCreate<Match extends Partial<InferInsert<TableType>>>(
        match: Match & { readonly [ColumnPropertyName in Exclude<keyof Match, keyof InferInsert<TableType>>]: never },
        values: Omit<InferInsert<TableType>, keyof Match>
    ): Promise<MutableRow<TableType>>
    {
        // A row of this repository's table, read in full.
        return await this.upserter().updateOrCreate(match as WriteShape, values as WriteShape) as MutableRow<TableType>;
    }

    /**
     * This repository, loading these relations on every read: each
     * relation once, one batched query per relation per level for all
     * the rows read — up to two for a `belongsToMany()`, its pivot and
     * then the rows the pivot links, and none where no row has a key to
     * match — beside the repository's `defaultWith`. The rows' type gains
     * exactly the relations named and, from a `public` `defaultWith`, the
     * defaults, wherever the repository's own class is the static type,
     * its own methods included, and not through a base type such as
     * `TableRepository<typeof comments>`.
     *
     * Refused here, before any SQL: a relation narrowed two different
     * ways, here or against `defaultWith`, with `QueryBuildError`; and a
     * relation the schema does not support, with
     * `RepositoryDefinitionError`.
     *
     * ```ts
     * const post = await this.posts.with(comments.author, tags).findOrFail(id);
     * ```
     */
    public with<This extends TableRepository<TableType, RowType>, Handles extends readonly RelationHandleFrom<TableType["$alias"]>[]>(
        this: This,
        ...handles: Handles
    ): TableRepository<TableType, WithRelations<WithRelations<RowType, HandleLoads<Handles>>, DefaultLoadsOf<This>>>
    {
        const requestedRelations = [...this.requestedRelations, ...RelationRequest.requireHandles(handles, this.table, "with()")];

        // Merged now, so a load that cannot run is refused before any SQL.
        this.relationRequestFor(requestedRelations);

        const view = this.deriveView();
        view.requestedRelations = requestedRelations;

        // The view loads the named relations onto every row it reads,
        // which is what its type adds.
        return view as unknown as TableRepository<TableType, WithRelations<WithRelations<RowType, HandleLoads<Handles>>, DefaultLoadsOf<This>>>;
    }

    /**
     * Loads these relations onto rows already read, in place, and hands
     * the same rows back typed with them: one batched query per relation
     * per level for all the rows — up to two for a `belongsToMany()`, its
     * pivot and then the rows the pivot links, and none where no row has
     * a key to match — replacing what each property held. Loads only
     * the relations named, and refuses what `with()` refuses, including a
     * relation narrowed differently from `defaultWith`. Before any SQL,
     * another request's row, or one whose request has ended, is refused
     * with its own `RequestOwnedObjectError`, and a row another unit of
     * work of this request tracks with `CrossRequestEntityError`: setting
     * its relations would attach rows to an object this unit of work does
     * not own.
     *
     * ```ts
     * const latest = await this.posts.query().latest().limit(20).get();
     * const withComments = await this.posts.load(latest, comments.author);
     * ```
     */
    public load<Handles extends readonly RelationHandleFrom<TableType["$alias"]>[]>(
        row: RowType,
        ...handles: Handles
    ): Promise<WithRelations<RowType, HandleLoads<Handles>>>;
    public load<Handles extends readonly RelationHandleFrom<TableType["$alias"]>[]>(
        rows: readonly RowType[],
        ...handles: Handles
    ): Promise<readonly WithRelations<RowType, HandleLoads<Handles>>[]>;
    public async load(rowOrRows: RowType | readonly RowType[], ...handles: readonly unknown[]): Promise<object>
    {
        const requested = RelationRequest.build(
            RelationRequest.requireHandles(handles, this.table, "load()"),
            this.defaultRelations(),
            { loadsDefaults: false, operationName: "load()", repositoryName: this.repositoryName }
        );
        const rows: readonly object[] = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];

        const read = getGlobalUnitOfWorkEngine().beginRead("load()");

        getGlobalUnitOfWorkEngine().requireOwnObjects(rows, read);

        await this.loadRelations(rows, requested, read);

        return rowOrRows;
    }

    /**
     * A query over the table that hands back what the finders do, and
     * loads relations with `with()`.
     */
    public override query(): RepositoryQuery<TableType, RowType, true>
    {
        // The reader this repository builds loads relations, so the query
        // can: `with()` asks the reader for one that loads more.
        return super.query() as unknown as RepositoryQuery<TableType, RowType, true>;
    }

    protected override get persistenceMapping(): PersistenceMapping
    {
        return "row";
    }

    protected override async hydrateRows(rows: readonly DatabaseRow[], read: TrackedRead): Promise<readonly RowType[]>
    {
        const state = read.liveState();

        // The builder builds each row afresh and keeps no reference to it,
        // so the repository adopts it as the row it hands out. The
        // relations its type names are loaded onto it by the reader,
        // before the read hands it back.
        return rows.map((row) => this.hydrateRow(row, state, () => row as RowType));
    }

    /**
     * A reader that loads the relations this repository's reads load —
     * its `defaultWith`, and those a view made by `with()` asks for — and
     * gives a reader that loads more for a query's `with()`.
     */
    protected override reader(): RepositoryReader<RowType>
    {
        return this.relationReader(this.requestedRelations);
    }

    protected override buildObjectBinding(): ObjectBinding
    {
        return new RowPersistence(this.table, this.keyMatcher).objectBinding();
    }

    private upserter(): RowUpserter
    {
        return new RowUpserter(this.table, this.binding, this.keyMatcher, this.writeConnection, this.connectionName);
    }

    private relationReader<ReaderRowType extends object>(requestedRelations: readonly AnyRelationHandle[]): RepositoryReader<ReaderRowType>
    {
        const requested = this.relationRequestFor(requestedRelations);

        return {
            hydrate: async (rows, read) =>
            {
                const hydratedRows = await this.hydrateRows(rows, read);

                await this.loadRelations(hydratedRows, requested, read);

                // The rows now carry the relations the reader's type names.
                return hydratedRows as unknown as readonly ReaderRowType[];
            },
            complete: async (objects, read) =>
            {
                await this.loadRelations(objects, requested, read);

                return objects;
            },
            withRelations: (handles) => this.relationReader([
                ...requestedRelations,
                ...RelationRequest.requireHandles(handles, this.table, "with()"),
            ]),
        };
    }

    /**
     * The relations a read loads: the defaults first, then
     * `requestedRelations`, merged, with their foreign keys worked out.
     */
    private relationRequestFor(requestedRelations: readonly AnyRelationHandle[]): readonly RequestedRelation[]
    {
        return RelationRequest.build(requestedRelations, this.defaultRelations(), {
            loadsDefaults: true,
            operationName: "with()",
            repositoryName: this.repositoryName,
        });
    }

    private async loadRelations(
        rows: readonly object[],
        requested: readonly RequestedRelation[],
        read: TrackedRead
    ): Promise<void>
    {
        if (requested.length === 0 || rows.length === 0)
        {
            return;
        }

        await new RelationLoader({
            repositoryName: this.repositoryName,
            read: read,
            connectionFor: (table) => this.connectionFor(table),
        }).load(rows, requested);
    }

    /**
     * The handles `defaultWith` lists, checked: each must be a handle of
     * this repository's own `relations`. Both fields are read from the
     * repository itself, never declared on this class, so a repository
     * without them has no relations and loads none by default. A
     * declaration that cannot stand is refused with
     * `RepositoryDefinitionError`, naming the field and the fix.
     */
    private defaultRelations(): readonly AnyRelationHandle[]
    {
        const declaredRelations = this.declaredRelations();
        const defaultWith: unknown = Reflect.get(this, "defaultWith");

        if (defaultWith === undefined)
        {
            return [];
        }

        if (Array.isArray(defaultWith) === false)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `its defaultWith is not a list. List handles of its own relations, such as ` +
                `defaultWith = [this.relations.author].`
            );
        }

        return (defaultWith as readonly unknown[]).map((entry, position) =>
        {
            if (entry instanceof RelationHandle && declaredRelations !== null && entry.$set === declaredRelations)
            {
                return entry;
            }

            throw new RepositoryDefinitionError(
                this.repositoryName,
                `entry ${position + 1} of its defaultWith is not a handle of its own relations. List handles of ` +
                `this.relations, such as this.relations.author, declared above defaultWith.`
            );
        });
    }

    /**
     * The repository's `relations`, checked, or `null` when it declares
     * none: made with `relations()` over the repository's own table, and
     * every relation in it declared so it can stand.
     */
    private declaredRelations(): RelationSet | null
    {
        const declaredRelations: unknown = Reflect.get(this, "relations");

        if (declaredRelations === undefined)
        {
            return null;
        }

        if (declaredRelations instanceof RelationSet)
        {
            return TableRepository.requireStandingRelations(declaredRelations, this.table, this.repositoryName);
        }

        throw new RepositoryDefinitionError(
            this.repositoryName,
            `its relations field does not hold relations made with relations(). Declare them with ` +
            `relations(${this.table.$alias}, { ... }).`
        );
    }

    /**
     * `relations`, refused when declared over another table, or when a
     * relation in it cannot stand. Otherwise it records this repository
     * as its own, so a refusal its handles make names the repository.
     */
    private static requireStandingRelations(relations: RelationSet, table: AnyTable, repositoryName: string): RelationSet
    {
        if (relations.$owner.$definition !== table.$definition)
        {
            throw new RepositoryDefinitionError(
                repositoryName,
                `its relations are declared for another table than its own. Declare them with ` +
                `relations(${table.$alias}, { ... }).`
            );
        }

        relations.$claim(repositoryName);

        if (relations.$definitionProblems.length > 0)
        {
            throw new RepositoryDefinitionError(repositoryName, relations.$definitionProblems.join(" "));
        }

        return relations;
    }

    /**
     * Which key `make()` generates when the caller leaves it out, as its
     * property name (`"id"`), or `null` when `make()` generates none.
     *
     * `make()` generates a key only when the table's primary key is one
     * uuid column the database would otherwise fill from its default,
     * such as `uuidPrimaryKey()`: making the UUIDv7 in the app gives the
     * new row its key before it is committed. Every other key is left
     * alone — for example a numeric key the database assigns on INSERT
     * (`idPrimaryKey()`, `serial()`), a uuid key with no default, which
     * the caller must give, or a composite key.
     */
    private get defaultedUuidKeyName(): string | null
    {
        if (this.defaultedUuidKeyMemo === null)
        {
            const definition = this.table.$definition;
            const [onlyKeyName] = definition.primaryKey;
            const keyColumn = definition.columns.find((column) => column.propertyName === onlyKeyName);

            const isDefaultedUuidKey = definition.primaryKey.length === 1
                && keyColumn !== undefined
                && keyColumn.definition.sqlType === "uuid"
                && keyColumn.definition.defaultValue !== null
                && keyColumn.definition.isGenerated === false;

            this.defaultedUuidKeyMemo = { keyPropertyName: isDefaultedUuidKey ? keyColumn.propertyName : null };
        }

        return this.defaultedUuidKeyMemo.keyPropertyName;
    }
}
