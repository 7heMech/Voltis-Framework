import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { RelationFilter } from "@voltis/modules/Database/Orm/Relations/RelationFilter";
import { RelationRequest } from "@voltis/modules/Database/Orm/Relations/RelationRequest";
import { SoftDeleteOptionGuard } from "@voltis/modules/Database/Orm/Repositories/Internal/SoftDeleteOptionGuard";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { FindOrFailOptions } from "@voltis/modules/Database/Orm/Types/FindOrFailOptions";
import type { HandleLoads } from "@voltis/modules/Database/Orm/Types/HandleLoads";
import type { RelationHandleFrom } from "@voltis/modules/Database/Orm/Types/RelationHandleFrom";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { RepositoryReader } from "@voltis/modules/Database/Orm/Types/RepositoryReader";
import type { WithRelations } from "@voltis/modules/Database/Orm/Types/WithRelations";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import type { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";
import { TrackingCapture } from "@voltis/modules/Database/Orm/UnitOfWork/TrackingCapture";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { ChunkOptions } from "@voltis/modules/Database/Query/Builders/Types/ChunkOptions";
import type { LockOptions } from "@voltis/modules/Database/Query/Builders/Types/LockOptions";
import type { OffsetPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/OffsetPaginateOptions";
import type { PaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/PaginateOptions";
import type { RequestPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/RequestPaginateOptions";
import type { Expression, OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { NoSoftDeletesTable } from "@voltis/modules/Database/Schema/Types/NoSoftDeletesTable";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { LinkedOffsetPage } from "@voltis/modules/Pagination/LinkedOffsetPage";
import type { LinkedPage } from "@voltis/modules/Pagination/LinkedPage";
import type { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import type { Page } from "@voltis/modules/Pagination/Page";
import { PaginationRequestReader } from "@voltis/modules/Pagination/Request/PaginationRequestReader";
import type { OffsetPageRequestOptions } from "@voltis/modules/Pagination/Request/Types/OffsetPageRequestOptions";

/**
 * A repository's narrowed view over one query of its table: it filters,
 * orders, limits and locks, and its finishing calls hand back what the
 * repository hands out — tracked by the request's unit of work when one
 * is live. Joins, partial selects and set operations are absent by
 * design: they change what a row is, so they stay on the query builder.
 * A table repository's query also loads relations with `with()` and
 * filters by them with `whereHas()` / `whereDoesntHave()`:
 * `LoadsRelations` is `true` for a query that can, and stays `boolean`
 * where that is not known, so a query of either tier fits the two-
 * argument type.
 *
 * Immutable like the builder under it: every call returns a new query.
 */
export class RepositoryQuery<TableType extends AnyTable, EntityType extends object, LoadsRelations extends boolean = boolean>
{
    public static readonly displayName: string = "RepositoryQuery";

    // Type-only: no value at runtime, read by the compiler alone. It
    // makes the compiler check `LoadsRelations`, so `with()` compiles
    // only on a query that can load relations, while such a query still
    // fits where any query of its table is expected.
    declare private readonly loadsRelationsVariance: () => LoadsRelations;

    private readonly builder: SelectQueryBuilder<RepositoryQueryState>;
    private readonly reader: RepositoryReader<EntityType>;
    private readonly table: TableType;

    public constructor(builder: SelectQueryBuilder<RepositoryQueryState>, reader: RepositoryReader<EntityType>, table: TableType)
    {
        this.builder = builder;
        this.reader = reader;
        this.table = table;
    }

    /**
     * Loads these relations onto every row the query hands back, beside
     * any already asked for — each relation once, one batched query per
     * relation per level, up to two for a `belongsToMany()`, and none
     * where no row has a key to match. The rows' type gains exactly the
     * relations named. A relation narrowed two different ways is
     * refused with `QueryBuildError` here, before any SQL.
     */
    public with<Handles extends readonly RelationHandleFrom<TableType["$alias"]>[]>(
        this: RepositoryQuery<TableType, EntityType, true>,
        ...handles: Handles
    ): RepositoryQuery<TableType, WithRelations<EntityType, HandleLoads<Handles>>, true>
    {
        if (this.reader.withRelations === null)
        {
            throw new QueryBuildError(
                `with() loads relations, which only a table repository declares; an aggregate loads whole, through ` +
                `its parts`
            );
        }

        // The reader loads the named relations onto the rows it hands
        // out, which is what the type adds.
        return new RepositoryQuery(
            this.builder,
            this.reader.withRelations(handles) as unknown as RepositoryReader<WithRelations<EntityType, HandleLoads<Handles>>>,
            this.table
        );
    }

    /**
     * Keeps the rows with at least one row the relation reaches,
     * narrowings included: a correlated `exists (...)` over the
     * relation's tables, which loads nothing.
     *
     * ```ts
     * this.users.query().whereHas(relations.posts.where(posts.createdAt.gte(since)));
     * ```
     */
    public whereHas(
        this: RepositoryQuery<TableType, EntityType, true>,
        relation: RelationHandleFrom<TableType["$alias"]>
    ): RepositoryQuery<TableType, EntityType, true>
    {
        return this.filterByRelation(relation, "whereHas()", false);
    }

    /**
     * Keeps the rows with no row the relation reaches, narrowings
     * included: the mirror of `whereHas()`, a correlated
     * `not exists (...)`.
     */
    public whereDoesntHave(
        this: RepositoryQuery<TableType, EntityType, true>,
        relation: RelationHandleFrom<TableType["$alias"]>
    ): RepositoryQuery<TableType, EntityType, true>
    {
        return this.filterByRelation(relation, "whereDoesntHave()", true);
    }

    public where(condition: Expression<boolean | null, TableType["$alias"], boolean>): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.where<string>(condition));
    }

    /**
     * Applies a plain function to the query — how a repository keeps a
     * reusable scope.
     */
    public pipe(transform: (query: RepositoryQuery<TableType, EntityType, LoadsRelations>) => RepositoryQuery<TableType, EntityType, LoadsRelations>): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return transform(this);
    }

    /**
     * Applies the callback when `condition` holds — a boolean, never a
     * truthiness test.
     */
    public when(
        condition: boolean,
        callback: (query: RepositoryQuery<TableType, EntityType, LoadsRelations>) => RepositoryQuery<TableType, EntityType, LoadsRelations>
    ): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return QueryOptionValidator.requireBoolean(condition, "when()") ? callback(this) : this;
    }

    /**
     * The mirror of `when()`: applies the callback when `condition` does not
     * hold.
     */
    public unless(
        condition: boolean,
        callback: (query: RepositoryQuery<TableType, EntityType, LoadsRelations>) => RepositoryQuery<TableType, EntityType, LoadsRelations>
    ): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return QueryOptionValidator.requireBoolean(condition, "unless()") ? this : callback(this);
    }

    /**
     * Runs the callback with the value when it is neither `null` nor
     * `undefined`.
     */
    public whenPresent<Value>(
        value: Value | null | undefined,
        callback: (query: RepositoryQuery<TableType, EntityType, LoadsRelations>, value: NonNullable<Value>) => RepositoryQuery<TableType, EntityType, LoadsRelations>
    ): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return value === null || value === undefined ? this : callback(this, value);
    }

    /**
     * The mirror of `whenPresent()`: runs the callback when the value is
     * `null` or `undefined`.
     */
    public whenAbsent(
        value: unknown,
        callback: (query: RepositoryQuery<TableType, EntityType, LoadsRelations>) => RepositoryQuery<TableType, EntityType, LoadsRelations>
    ): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return value === null || value === undefined ? callback(this) : this;
    }

    public orderBy(...orders: readonly OrderExpression<TableType["$alias"]>[]): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.orderBy<string>(...orders));
    }

    /** Replaces any ordering so far. */
    public reorder(...orders: readonly OrderExpression<TableType["$alias"]>[]): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.reorder<string>(...orders));
    }

    /**
     * Newest first by the given column, or by the table's declared
     * `createdAt` property.
     */
    public latest(column?: Expression<unknown, TableType["$alias"], boolean>): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.latest<string>(column));
    }

    /** Oldest first: the mirror of `latest()`. */
    public oldest(column?: Expression<unknown, TableType["$alias"], boolean>): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.oldest<string>(column));
    }

    public limit(count: number): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.limit(count));
    }

    public offset(count: number): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.offset(count));
    }

    public lockForUpdate(options: LockOptions = {}): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.lockForUpdate(options));
    }

    public lockForNoKeyUpdate(options: LockOptions = {}): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.lockForNoKeyUpdate(options));
    }

    public lockForShare(options: LockOptions = {}): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.lockForShare(options));
    }

    public lockForKeyShare(options: LockOptions = {}): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.lockForKeyShare(options));
    }

    /** Includes retired rows, on a table declaring the `softDeletes` option. */
    public withTrashed(): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return this.derive(this.builder.withTrashed());
    }

    /**
     * Only retired rows, on a table declaring the `softDeletes` option. A
     * compile error on a table declared without it, and refused with
     * `QueryBuildError` should one reach it, as the repository's own
     * `onlyTrashed()` is: every row of such a table is live, so no row
     * could answer.
     */
    public onlyTrashed(this: TableType extends NoSoftDeletesTable ? never : this): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        // The `this` type refuses a table without the option; a table
        // whose type lost the mark is refused here instead.
        const query = this as unknown as RepositoryQuery<TableType, EntityType, LoadsRelations>;

        SoftDeleteOptionGuard.requireOption(query.table, "onlyTrashed()");

        return query.derive(query.builder.onlyTrashed());
    }

    public async get(): Promise<readonly EntityType[]>
    {
        const read = getGlobalUnitOfWorkEngine().beginRead("get()");

        return await this.reader.hydrate(await this.builder.get(), read);
    }

    /** The first row, or `null` when none matches. */
    public async first(): Promise<EntityType | null>
    {
        const read = getGlobalUnitOfWorkEngine().beginRead("first()");
        const row = await this.builder.first();

        return row === null ? null : await this.hydrateOne(row, read);
    }

    /**
     * The first row, or the error for none: the per-call `notFound`, or
     * `EntityNotFoundError` naming the table and the statement. A query
     * has no key, so the repository's `notFoundError(key)` does not apply.
     */
    public async firstOrFail(options: FindOrFailOptions = {}): Promise<EntityType>
    {
        const read = getGlobalUnitOfWorkEngine().beginRead("firstOrFail()");
        const row = await this.builder.first();

        if (row === null)
        {
            throw options.notFound?.() ?? new EntityNotFoundError(
                "firstOrFail()",
                PersistedSubject.tableNameOf(this.table.$definition),
                this.builder.limit(1).toSql().text
            );
        }

        return await this.hydrateOne(row, read);
    }

    public async count(): Promise<number>
    {
        return await this.builder.count();
    }

    public async exists(): Promise<boolean>
    {
        return await this.builder.exists();
    }

    /**
     * One keyset page, its rows handed out as the repository hands rows
     * out. With an options bag, a `Page`; with a request, a `LinkedPage`
     * read from and linked to that request — the query builder's
     * `paginate()` in both forms.
     */
    public paginate(options: PaginateOptions): Promise<Page<EntityType>>;
    public paginate(request: HttpRequest, options?: RequestPaginateOptions): Promise<LinkedPage<EntityType>>;
    public async paginate(
        requestOrOptions: HttpRequest | PaginateOptions,
        requestOptions: RequestPaginateOptions = {}
    ): Promise<Page<EntityType>>
    {
        const read = getGlobalUnitOfWorkEngine().beginRead("paginate()");
        const page = PaginationRequestReader.isHttpRequest(requestOrOptions)
            ? await this.builder.paginate(requestOrOptions, requestOptions)
            : await this.builder.paginate(requestOrOptions);

        return await this.mapKeysetPage(page, read);
    }

    /**
     * One page by number, its rows handed out as the repository hands
     * rows out — the query builder's `paginateByOffset()` in both forms.
     */
    public paginateByOffset(options: OffsetPaginateOptions): Promise<OffsetPage<EntityType>>;
    public paginateByOffset(request: HttpRequest, options?: OffsetPageRequestOptions): Promise<LinkedOffsetPage<EntityType>>;
    public async paginateByOffset(
        requestOrOptions: HttpRequest | OffsetPaginateOptions,
        requestOptions: OffsetPageRequestOptions = {}
    ): Promise<OffsetPage<EntityType>>
    {
        const read = getGlobalUnitOfWorkEngine().beginRead("paginateByOffset()");
        const page = PaginationRequestReader.isHttpRequest(requestOrOptions)
            ? await this.builder.paginateByOffset(requestOrOptions, requestOptions)
            : await this.builder.paginateByOffset(requestOrOptions);

        return await this.mapOffsetPage(page, read);
    }

    /**
     * Keyset batches that hold no connection between them, each batch
     * handed out as the repository hands rows out — the query builder's
     * `chunk()` in both forms: an async generator, or a callback whose
     * `false` stops the walk.
     *
     * A walk holds one batch at a time: before it reads the next, the
     * request's identity map lets go of the objects the batch made — its
     * rows, with the rows their relations and parts loaded — so a later
     * read of one of those rows builds a new object, while an object the
     * app keeps keeps its record and commits as an UPDATE when staged.
     * One the request held before the batch stays in the identity map,
     * and one already staged still commits. The callback form lets go of
     * each batch once its callback returns, `false` included, so only a
     * callback that throws leaves its batch there; the generator form
     * lets go of a batch when it is resumed for the next one, so a walk
     * stopped early keeps its last batch there.
     */
    public chunk(size: number, options?: ChunkOptions<RepositoryQueryState>): AsyncGenerator<readonly EntityType[], void, undefined>;
    public chunk(
        size: number,
        callback: (batch: readonly EntityType[]) => Promise<boolean | void> | boolean | void,
        options?: ChunkOptions<RepositoryQueryState>
    ): Promise<void>;
    public chunk(
        size: number,
        callbackOrOptions?: ((batch: readonly EntityType[]) => Promise<boolean | void> | boolean | void) | ChunkOptions<RepositoryQueryState>,
        trailingOptions?: ChunkOptions<RepositoryQueryState>
    ): AsyncGenerator<readonly EntityType[], void, undefined> | Promise<void>
    {
        if (typeof callbackOrOptions === "function")
        {
            return this.walkBatches(size, callbackOrOptions, trailingOptions);
        }

        return this.hydratedBatches(this.builder.chunk(size, callbackOrOptions));
    }

    /** `chunk()`'s callback form: the read begun before the first batch's SQL, each batch handed to `callback`. */
    private async walkBatches(
        size: number,
        callback: (batch: readonly EntityType[]) => Promise<boolean | void> | boolean | void,
        options: ChunkOptions<RepositoryQueryState> | undefined
    ): Promise<void>
    {
        const read = getGlobalUnitOfWorkEngine().beginRead("chunk()");

        await this.builder.chunk(
            size,
            async (batch) =>
            {
                const { result: hydratedBatch, capture } = await this.hydrateBatch(batch, read);
                const callbackOutcome = await callback(hydratedBatch);

                // The callback is done with the batch, and the walk reads
                // the next one only once it returns.
                capture.release();

                return callbackOutcome;
            },
            options
        );
    }

    /** `chunk()`'s generator form, whose read begins at its first pull, before the first batch's SQL. */
    private async *hydratedBatches(
        batches: AsyncGenerator<readonly DatabaseRow[], void, undefined>
    ): AsyncGenerator<readonly EntityType[], void, undefined>
    {
        const read = getGlobalUnitOfWorkEngine().beginRead("chunk()");

        for await (const batch of batches)
        {
            const { result: hydratedBatch, capture } = await this.hydrateBatch(batch, read);

            yield hydratedBatch;

            // Resumed for the next batch, so the walk's consumer is done
            // with this one.
            capture.release();
        }
    }

    /** A batch's rows handed out, with every object their hydration started tracking captured. */
    private async hydrateBatch(batch: readonly DatabaseRow[], read: TrackedRead): Promise<{ readonly result: readonly EntityType[]; readonly capture: TrackingCapture }>
    {
        return await TrackingCapture.around(async () => await this.reader.hydrate(batch, read));
    }

    private async hydrateOne(row: DatabaseRow, read: TrackedRead): Promise<EntityType>
    {
        const [hydrated] = await this.reader.hydrate([row], read);

        return hydrated as EntityType;
    }

    /**
     * A page of rows as a page of what the repository hands out. The rows
     * are hydrated together first, so an aggregate's parts load in one
     * batch, then the page maps each row to its result by position; a
     * linked page's own `through()` keeps it linked.
     */
    private async mapKeysetPage(page: Page<DatabaseRow>, read: TrackedRead): Promise<Page<EntityType>>
    {
        const hydrated = await this.reader.hydrate(page.items, read);

        return page.through((_row, index) => hydrated[index] as EntityType);
    }

    /** The offset twin of `mapKeysetPage()`. */
    private async mapOffsetPage(page: OffsetPage<DatabaseRow>, read: TrackedRead): Promise<OffsetPage<EntityType>>
    {
        const hydrated = await this.reader.hydrate(page.items, read);

        return page.through((_row, index) => hydrated[index] as EntityType);
    }

    /**
     * Filters by a relation the query's table declares: refused, before
     * any SQL, on an aggregate repository's query, which loads no
     * relations, and for anything but a handle whose relations start
     * from the query's table.
     */
    private filterByRelation(
        this: RepositoryQuery<TableType, EntityType, true>,
        relation: unknown,
        call: "whereHas()" | "whereDoesntHave()",
        negated: boolean
    ): RepositoryQuery<TableType, EntityType, true>
    {
        if (this.reader.withRelations === null)
        {
            throw new QueryBuildError(
                `${call} filters by a relation, which only a table repository declares; an aggregate is reached by ` +
                `its own repository`
            );
        }

        const handle = RelationRequest.requireHandle(relation, this.table, call);

        return this.derive(this.builder.where(RelationFilter.exists(handle, call, negated)));
    }

    /**
     * A derived builder as a new query. Every clause here references only
     * this query's own table, so the builder's unresolved-reference set
     * stays empty.
     */
    private derive(builder: SelectQueryBuilder<RepositoryQueryState>): RepositoryQuery<TableType, EntityType, LoadsRelations>
    {
        return new RepositoryQuery(builder, this.reader, this.table);
    }
}
