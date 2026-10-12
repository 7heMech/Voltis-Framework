import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { FindOrFailOptions } from "@voltis/modules/Database/Orm/Types/FindOrFailOptions";
import type { RepositoryHydrator } from "@voltis/modules/Database/Orm/Types/RepositoryHydrator";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { ChunkOptions } from "@voltis/modules/Database/Query/Builders/Types/ChunkOptions";
import type { LockOptions } from "@voltis/modules/Database/Query/Builders/Types/LockOptions";
import type { OffsetPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/OffsetPaginateOptions";
import type { PaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/PaginateOptions";
import type { RequestPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/RequestPaginateOptions";
import type { Expression, OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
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
 *
 * Immutable like the builder under it: every call returns a new query.
 */
export class RepositoryQuery<TableType extends AnyTable, EntityType extends object>
{
    public static readonly displayName: string = "RepositoryQuery";

    private readonly builder: SelectQueryBuilder<RepositoryQueryState>;
    private readonly hydrator: RepositoryHydrator<EntityType>;
    private readonly tableName: string;

    public constructor(builder: SelectQueryBuilder<RepositoryQueryState>, hydrator: RepositoryHydrator<EntityType>, tableName: string)
    {
        this.builder = builder;
        this.hydrator = hydrator;
        this.tableName = tableName;
    }

    public where(condition: Expression<boolean | null, TableType["$alias"], boolean>): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.where<string>(condition));
    }

    /**
     * Applies a plain function to the query — how a repository keeps a
     * reusable scope.
     */
    public pipe(transform: (query: RepositoryQuery<TableType, EntityType>) => RepositoryQuery<TableType, EntityType>): RepositoryQuery<TableType, EntityType>
    {
        return transform(this);
    }

    /**
     * Applies the callback when `condition` holds — a boolean, never a
     * truthiness test.
     */
    public when(
        condition: boolean,
        callback: (query: RepositoryQuery<TableType, EntityType>) => RepositoryQuery<TableType, EntityType>
    ): RepositoryQuery<TableType, EntityType>
    {
        return QueryOptionValidator.requireBoolean(condition, "when()") ? callback(this) : this;
    }

    /**
     * The mirror of `when()`: applies the callback when `condition` does not
     * hold.
     */
    public unless(
        condition: boolean,
        callback: (query: RepositoryQuery<TableType, EntityType>) => RepositoryQuery<TableType, EntityType>
    ): RepositoryQuery<TableType, EntityType>
    {
        return QueryOptionValidator.requireBoolean(condition, "unless()") ? this : callback(this);
    }

    /**
     * Runs the callback with the value when it is neither `null` nor
     * `undefined`.
     */
    public whenPresent<Value>(
        value: Value | null | undefined,
        callback: (query: RepositoryQuery<TableType, EntityType>, value: NonNullable<Value>) => RepositoryQuery<TableType, EntityType>
    ): RepositoryQuery<TableType, EntityType>
    {
        return value === null || value === undefined ? this : callback(this, value);
    }

    /**
     * The mirror of `whenPresent()`: runs the callback when the value is
     * `null` or `undefined`.
     */
    public whenAbsent(
        value: unknown,
        callback: (query: RepositoryQuery<TableType, EntityType>) => RepositoryQuery<TableType, EntityType>
    ): RepositoryQuery<TableType, EntityType>
    {
        return value === null || value === undefined ? callback(this) : this;
    }

    public orderBy(...orders: readonly OrderExpression<TableType["$alias"]>[]): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.orderBy<string>(...orders));
    }

    /** Replaces any ordering so far. */
    public reorder(...orders: readonly OrderExpression<TableType["$alias"]>[]): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.reorder<string>(...orders));
    }

    /**
     * Newest first by the given column, or by the table's declared
     * `createdAt` property.
     */
    public latest(column?: Expression<unknown, TableType["$alias"], boolean>): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.latest<string>(column));
    }

    /** Oldest first: the mirror of `latest()`. */
    public oldest(column?: Expression<unknown, TableType["$alias"], boolean>): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.oldest<string>(column));
    }

    public limit(count: number): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.limit(count));
    }

    public offset(count: number): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.offset(count));
    }

    public lockForUpdate(options: LockOptions = {}): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.lockForUpdate(options));
    }

    public lockForNoKeyUpdate(options: LockOptions = {}): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.lockForNoKeyUpdate(options));
    }

    public lockForShare(options: LockOptions = {}): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.lockForShare(options));
    }

    public lockForKeyShare(options: LockOptions = {}): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.lockForKeyShare(options));
    }

    /** Includes retired rows, on a table declaring the `softDeletes` option. */
    public withTrashed(): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.withTrashed());
    }

    /** Only retired rows, on a table declaring the `softDeletes` option. */
    public onlyTrashed(): RepositoryQuery<TableType, EntityType>
    {
        return this.derive(this.builder.onlyTrashed());
    }

    public async get(): Promise<readonly EntityType[]>
    {
        return await this.hydrator(await this.builder.get(), "get()");
    }

    /** The first row, or `null` when none matches. */
    public async first(): Promise<EntityType | null>
    {
        const row = await this.builder.first();

        return row === null ? null : await this.hydrateOne(row, "first()");
    }

    /**
     * The first row, or the error for none: the per-call `notFound`, or
     * `EntityNotFoundError` naming the table and the statement. A query
     * has no key, so the repository's `notFoundError(key)` does not apply.
     */
    public async firstOrFail(options: FindOrFailOptions = {}): Promise<EntityType>
    {
        const row = await this.builder.first();

        if (row === null)
        {
            throw options.notFound?.() ?? new EntityNotFoundError(this.tableName, this.builder.limit(1).toSql().text);
        }

        return await this.hydrateOne(row, "firstOrFail()");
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
        const page = PaginationRequestReader.isHttpRequest(requestOrOptions)
            ? await this.builder.paginate(requestOrOptions, requestOptions)
            : await this.builder.paginate(requestOrOptions);

        return await this.mapKeysetPage(page, "paginate()");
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
        const page = PaginationRequestReader.isHttpRequest(requestOrOptions)
            ? await this.builder.paginateByOffset(requestOrOptions, requestOptions)
            : await this.builder.paginateByOffset(requestOrOptions);

        return await this.mapOffsetPage(page, "paginateByOffset()");
    }

    /**
     * Keyset batches that hold no connection between them, each batch
     * handed out as the repository hands rows out — the query builder's
     * `chunk()` in both forms: an async generator, or a callback whose
     * `false` stops the walk.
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
        // TODO: release each batch from the identity map before the next
        // is fetched, so a long walk holds one batch at a time — lands
        // with the tracking warning.
        if (typeof callbackOrOptions === "function")
        {
            return this.builder.chunk(
                size,
                async (batch) => await callbackOrOptions(await this.hydrator(batch, "chunk()")),
                trailingOptions
            );
        }

        return this.hydratedBatches(this.builder.chunk(size, callbackOrOptions));
    }

    private async *hydratedBatches(
        batches: AsyncGenerator<readonly DatabaseRow[], void, undefined>
    ): AsyncGenerator<readonly EntityType[], void, undefined>
    {
        for await (const batch of batches)
        {
            yield await this.hydrator(batch, "chunk()");
        }
    }

    private async hydrateOne(row: DatabaseRow, operation: RepositoryReadOperation): Promise<EntityType>
    {
        const [hydrated] = await this.hydrator([row], operation);

        return hydrated as EntityType;
    }

    /**
     * A page of rows as a page of what the repository hands out. The rows
     * are hydrated together first, so an aggregate's parts load in one
     * batch, then the page maps each row to its result by position; a
     * linked page's own `through()` keeps it linked.
     */
    private async mapKeysetPage(page: Page<DatabaseRow>, operation: RepositoryReadOperation): Promise<Page<EntityType>>
    {
        const hydrated = await this.hydrator(page.items, operation);

        return page.through((_row, index) => hydrated[index] as EntityType);
    }

    /** The offset twin of `mapKeysetPage()`. */
    private async mapOffsetPage(page: OffsetPage<DatabaseRow>, operation: RepositoryReadOperation): Promise<OffsetPage<EntityType>>
    {
        const hydrated = await this.hydrator(page.items, operation);

        return page.through((_row, index) => hydrated[index] as EntityType);
    }

    /**
     * A derived builder as a new query. Every clause here references only
     * this query's own table, so the builder's unresolved-reference set
     * stays empty.
     */
    private derive(builder: SelectQueryBuilder<RepositoryQueryState>): RepositoryQuery<TableType, EntityType>
    {
        return new RepositoryQuery(builder, this.hydrator, this.tableName);
    }
}
