import { Expression, OrderExpression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DatabaseValueDomain } from "#voltis/modules/Database/Sql/DatabaseValueDomain";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { JoinKind } from "#voltis/modules/Database/Query/Ast/JoinKind";
import { KeysetChunker } from "#voltis/modules/Database/Query/Execution/KeysetChunker";
import { CursorDirectionError } from "#voltis/modules/Database/Errors/CursorDirectionError";
import { InvalidCursorError } from "#voltis/modules/Database/Errors/InvalidCursorError";
import { InvalidCursorException } from "#voltis/modules/Pagination/Exceptions/InvalidCursorException";
import { KeysetPaginator } from "#voltis/modules/Database/Query/Execution/KeysetPaginator";
import { PaginationRequestReader } from "#voltis/modules/Pagination/Request/PaginationRequestReader";
import { LockStrength } from "#voltis/modules/Database/Types/LockStrength";
import { LockWait } from "#voltis/modules/Database/Query/Ast/LockWait";
import { NamedQuery } from "#voltis/modules/Database/Query/Builders/NamedQuery";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryOptionValidator } from "#voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import { ResultStream } from "#voltis/modules/Database/Query/Execution/ResultStream";
import { SPLICE_INTO } from "#voltis/modules/Database/Sql/SpliceProtocol";
import { SelectionResolver } from "#voltis/modules/Database/Query/Builders/Internal/SelectionResolver";
import { SetOperator } from "#voltis/modules/Database/Query/Ast/SetOperator";
import { SingleValueExtractor } from "#voltis/modules/Database/Internal/SingleValueExtractor";
import { SoftDeleteAssembler } from "#voltis/modules/Database/Query/Builders/Internal/SoftDeleteAssembler";
import { SoftDeleteMode } from "#voltis/modules/Database/Query/Builders/Types/SoftDeleteMode";
import { SoftDeleteScope } from "#voltis/modules/Database/Query/Builders/Internal/SoftDeleteScope";
import { StatementBuilder } from "#voltis/modules/Database/Query/Builders/StatementBuilder";
import { SubqueryExpression } from "#voltis/modules/Database/Query/Expressions/SubqueryExpression";
import { WindowExpression } from "#voltis/modules/Database/Query/Expressions/WindowExpression";
import { random } from "#voltis/modules/Database/Query/Helpers/random";
import type {
    AfterAddSelect,
    AfterFullJoin,
    AfterJoin,
    AfterLateralJoin,
    AfterRightJoin,
    AfterSelect,
    AfterSetOperation,
    AfterWhere,
    FromState,
} from "#voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type {
    AddSelectGuard,
    CompatibleRowsGuard,
    DuplicateKeyGuard,
    ExecutableGuard,
    FlatRowGuard,
    SingleCellOf,
    SingleCiphertextMarkOf,
    SingleColumnGuard,
} from "#voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
import type { ChunkOptions } from "#voltis/modules/Database/Query/Builders/Types/ChunkOptions";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { CompiledQuery } from "#voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import type { KeysetPageRequest } from "#voltis/modules/Pagination/Request/KeysetPageRequest";
import type { LinkedOffsetPage } from "#voltis/modules/Pagination/LinkedOffsetPage";
import type { LinkedPage } from "#voltis/modules/Pagination/LinkedPage";
import type { FlatFamiliesOf, FlatRowOf, ResultOf } from "#voltis/modules/Database/Query/Builders/Types/QueryResult";
import type { KeysetContext } from "#voltis/modules/Database/Query/Execution/Types/KeysetContext";
import type { LockOptions } from "#voltis/modules/Database/Query/Builders/Types/LockOptions";
import type { NamedQueryLike } from "#voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { NamedQueryTable } from "#voltis/modules/Database/Query/Builders/Types/NamedQueryColumns";
import type { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import type { OffsetPaginateOptions } from "#voltis/modules/Database/Query/Builders/Types/OffsetPaginateOptions";
import type { OffsetPageRequestOptions } from "#voltis/modules/Pagination/Request/Types/OffsetPageRequestOptions";
import type { Page } from "#voltis/modules/Pagination/Page";
import type { PaginateOptions } from "#voltis/modules/Database/Query/Builders/Types/PaginateOptions";
import type { QueryBuilderDependencies } from "#voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { RequestPaginateOptions } from "#voltis/modules/Database/Query/Builders/Types/RequestPaginateOptions";
import type { QueryState } from "#voltis/modules/Database/Query/Builders/Types/QueryState";
import type { SelectStatementNode, SetOperationNode, StatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";
import type { SelectShape } from "#voltis/modules/Database/Query/Builders/Types/SelectShape";
import type { Selectable } from "#voltis/modules/Database/Query/Expressions/Types/Selectable";
import type { SelectedItem } from "#voltis/modules/Database/Query/Builders/Types/SelectedItem";
import type { SoftDeleteTable } from "#voltis/modules/Database/Query/Builders/Types/SoftDeleteTable";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "#voltis/modules/Database/Sql/SqlDialect";
import type { SqlSpliceable } from "#voltis/modules/Database/Sql/SpliceProtocol";
import type { StreamOptions } from "#voltis/modules/Database/Query/Builders/Types/StreamOptions";
import type { WindowSpec } from "#voltis/modules/Database/Query/Expressions/Types/WindowSpec";
import type { SourceNode, WithNode } from "#voltis/modules/Database/Query/Ast/SourceNode";

/**
 * The read builder: an immutable description of one select — every
 * method returns a NEW builder over a new statement node, so branching
 * is free, there is no `clone()`, and executing a builder twice runs
 * the query twice. The phantom `$state` carries the sources, the
 * selection and the free references; each clause method returns the
 * builder under the state it transitions to, and the terminals are
 * gated by `this`-typed guards — a query with an unresolved reference
 * cannot execute, and a subquery's free set is exactly what it needs
 * from its outer query, which is what makes correlation free of any
 * API.
 *
 * Inside a guarded method `this` is typed by the guard, so the body
 * reads the builder through one narrowing cast — the guard did its
 * work at the call site. The runtime backs the guards with their own
 * refusals (`QueryBuildError`, or the grammar's scope check) for
 * JavaScript callers, with one exception: the set operations'
 * compatible-rows guard is type-level only — a mismatched pair is
 * refused by the server, not before it.
 *
 * Routing nature is declared from the node: a select reads, unless
 * its `with` clause carries a data-modifying query — that write runs
 * wherever the select runs, so the statement is write-natured like the
 * raw returning verbs. A lock anywhere in the statement — its own, a
 * CTE's, a subquery's — is recorded on the compiled statement by the
 * grammar, and the connection running the statement refuses it outside
 * a transaction before any socket is touched; the only place a locking
 * select ever runs is its transaction's session, which is why a lock
 * alone needs no write-side nature.
 *
 * A table declaring the `softDeletes` option has its retired rows
 * hidden from every read unless `withTrashed()` / `onlyTrashed()` says
 * otherwise. The builder keeps the statement it was given — every
 * clause method derives from that — and adds the filter when the
 * statement is read out (`node`), so a later `withTrashed()` still
 * applies and no predicate is ever baked into a derived builder.
 */
export class SelectQueryBuilder<State extends QueryState> extends StatementBuilder implements SqlSpliceable
{
    /**
     * Rows per server round trip when `stream()` is given no
     * `batchSize`: large enough that a wide scan is not a round trip
     * per handful of rows, small enough that one batch is never a
     * surprising amount of memory.
     */
    public static readonly DEFAULT_STREAM_BATCH_SIZE: number = 500;

    public declare readonly $state: State;
    public declare readonly $free: State["free"];

    /** The statement as this builder was given it — what every clause method derives from. */
    private readonly rawNode: SelectStatementNode | SetOperationNode;

    private readonly sources: readonly SourceLike[];
    private readonly selectedItems: readonly SelectedItem[] | null;
    private readonly referencedAliases: readonly string[];
    private readonly softDeleteScope: SoftDeleteScope;

    // The assembled statement, built on first read and kept: a CTE is
    // matched to its references by node identity, so every read of one
    // builder must hand back the same object.
    private assembledNode: SelectStatementNode | SetOperationNode | null = null;

    public constructor(dependencies: QueryBuilderDependencies, shape: SelectShape)
    {
        super(dependencies);
        this.rawNode = shape.node;
        this.sources = shape.sources;
        this.selectedItems = shape.selectedItems;
        this.referencedAliases = shape.referencedAliases;
        this.softDeleteScope = shape.softDeleteScope;
    }

    /**
     * The statement as it runs: the clauses this builder was given, plus
     * the read filter of every soft-delete table it reads. Every outward
     * read goes through it — compiling, every terminal, a subquery, a
     * named query, a splice, a set operation's sides.
     */
    public get node(): SelectStatementNode | SetOperationNode
    {
        this.assembledNode ??= SoftDeleteAssembler.assembleSelect(this.rawNode, this.softDeleteScope);

        return this.assembledNode;
    }

    /** The read entry: one source, nothing selected — the flat row of that source until a join or a select changes the shape. */
    public static from<Source extends SourceLike, ExtraFree extends string = never>(
        dependencies: QueryBuilderDependencies,
        source: Source,
        withNode: WithNode | null
    ): SelectQueryBuilder<FromState<Source, ExtraFree>>
    {
        return new SelectQueryBuilder<FromState<Source, ExtraFree>>(dependencies, {
            node: {
                kind: "select",
                with: withNode,
                distinct: null,
                projection: null,
                from: source.$toSourceNode(),
                joins: [],
                where: null,
                groupBy: [],
                having: null,
                windows: [],
                orderBy: [],
                limit: null,
                offset: null,
                lock: null,
            },
            sources: [source],
            selectedItems: null,
            referencedAliases: source.$freeAliases,
            softDeleteScope: SoftDeleteScope.LIVE,
        });
    }

    // ------------------------------------------------------------------
    // Sources
    // ------------------------------------------------------------------

    public innerJoin<Source extends SourceLike, Refs extends string>(
        source: Source,
        on: Expression<boolean | null, Refs, boolean>
    ): SelectQueryBuilder<AfterJoin<State, Source, false, Refs>>
    {
        return this.join<AfterJoin<State, Source, false, Refs>>(JoinKind.Inner, false, source, on);
    }

    /** The joined source becomes nullable — as a whole in the nested shape, per column once selected. */
    public leftJoin<Source extends SourceLike, Refs extends string>(
        source: Source,
        on: Expression<boolean | null, Refs, boolean>
    ): SelectQueryBuilder<AfterJoin<State, Source, true, Refs>>
    {
        return this.join<AfterJoin<State, Source, true, Refs>>(JoinKind.Left, false, source, on);
    }

    /** Every source before it becomes nullable. */
    public rightJoin<Source extends SourceLike, Refs extends string>(
        source: Source,
        on: Expression<boolean | null, Refs, boolean>
    ): SelectQueryBuilder<AfterRightJoin<State, Source, Refs>>
    {
        return this.join<AfterRightJoin<State, Source, Refs>>(JoinKind.Right, false, source, on);
    }

    /** Every source becomes nullable. */
    public fullJoin<Source extends SourceLike, Refs extends string>(
        source: Source,
        on: Expression<boolean | null, Refs, boolean>
    ): SelectQueryBuilder<AfterFullJoin<State, Source, Refs>>
    {
        return this.join<AfterFullJoin<State, Source, Refs>>(JoinKind.Full, false, source, on);
    }

    public crossJoin<Source extends SourceLike>(source: Source): SelectQueryBuilder<AfterJoin<State, Source, false, never>>
    {
        return this.join<AfterJoin<State, Source, false, never>>(JoinKind.Cross, false, source, null);
    }

    /** A lateral join: the named query may reference the sources before it; without a condition the join is `on true`. */
    public innerJoinLateral<Source extends SourceLike, Refs extends string = never>(
        source: Source,
        on?: Expression<boolean | null, Refs, boolean>
    ): SelectQueryBuilder<AfterLateralJoin<State, Source, false, Refs>>
    {
        return this.join<AfterLateralJoin<State, Source, false, Refs>>(JoinKind.Inner, true, source, on ?? null);
    }

    public leftJoinLateral<Source extends SourceLike, Refs extends string = never>(
        source: Source,
        on?: Expression<boolean | null, Refs, boolean>
    ): SelectQueryBuilder<AfterLateralJoin<State, Source, true, Refs>>
    {
        return this.join<AfterLateralJoin<State, Source, true, Refs>>(JoinKind.Left, true, source, on ?? null);
    }

    // ------------------------------------------------------------------
    // Projection
    // ------------------------------------------------------------------

    /**
     * Replaces the projection — columns, aliased expressions, free
     * functions under their own names, table references and column
     * sets expanded to their columns — and makes the result flat. Two
     * items on one output key are refused at compile time and at
     * runtime.
     */
    public select<Items extends readonly Selectable<string>[]>(
        this: DuplicateKeyGuard<Items, SelectQueryBuilder<State>>,
        ...items: Items
    ): SelectQueryBuilder<AfterSelect<State, Items>>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        return builder.replaceSelection<AfterSelect<State, Items>>([], items);
    }

    /** Extends the projection; with nothing selected yet, it is `select()`. */
    public addSelect<Items extends readonly Selectable<string>[]>(
        this: AddSelectGuard<State, Items, SelectQueryBuilder<State>>,
        ...items: Items
    ): SelectQueryBuilder<AfterAddSelect<State, Items>>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        return builder.replaceSelection<AfterAddSelect<State, Items>>(builder.selectedItems ?? [], items);
    }

    public distinct(): SelectQueryBuilder<State>
    {
        const select = this.requireSelectNode("distinct()");

        SelectQueryBuilder.requireUnencryptedProjection(
            "distinct()",
            select,
            "never collapse into one row; de-duplicate in the application, or leave the column out of the select list"
        );

        return this.deriveBuilder<State>({ node: { ...select, distinct: { kind: "distinct", on: [] } } });
    }

    /** `distinct on (…)`; the ordering must begin with the same expressions — checked at compile time, before the server answers `42P10`. */
    public distinctOn<Refs extends string>(...expressions: readonly Expression<unknown, Refs, boolean>[]): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const select = this.requireSelectNode("distinctOn()");

        if (expressions.length === 0)
        {
            throw new QueryBuildError("distinctOn() needs at least one expression");
        }

        SelectQueryBuilder.requireUnencryptedExpressions(
            "distinctOn()",
            expressions,
            "never collapse into one row; de-duplicate in the application"
        );

        return this.deriveBuilder<AfterWhere<State, Refs>>({
            node: { ...select, distinct: { kind: "distinct", on: expressions.map((expression) => expression.node) } },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, ...expressions.map((expression) => expression.referencedAliases)),
        });
    }

    // ------------------------------------------------------------------
    // Filters and grouping
    // ------------------------------------------------------------------

    /** AND-chained: every `where()` narrows further; `or` / `not` live on the expression. */
    public where<Refs extends string>(condition: Expression<boolean | null, Refs, boolean>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const select = this.requireSelectNode("where()");

        return this.deriveBuilder<AfterWhere<State, Refs>>({
            node: { ...select, where: StatementBuilder.conjoin(select.where, condition.node) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
        });
    }

    public groupBy<Refs extends string>(...expressions: readonly Expression<unknown, Refs, boolean>[]): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const select = this.requireSelectNode("groupBy()");

        SelectQueryBuilder.requireUnencryptedExpressions(
            "groupBy()",
            expressions,
            "never share a group; group in the application"
        );

        return this.deriveBuilder<AfterWhere<State, Refs>>({
            node: { ...select, groupBy: [...select.groupBy, ...expressions.map((expression) => expression.node)] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, ...expressions.map((expression) => expression.referencedAliases)),
        });
    }

    public having<Refs extends string>(condition: Expression<boolean | null, Refs, boolean>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const select = this.requireSelectNode("having()");

        return this.deriveBuilder<AfterWhere<State, Refs>>({
            node: { ...select, having: StatementBuilder.conjoin(select.having, condition.node) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
        });
    }

    // ------------------------------------------------------------------
    // Soft deletes
    // ------------------------------------------------------------------

    /**
     * Reads the retired rows of soft-delete tables too: every one the
     * statement reads, or only the tables named — `withTrashed(comments)`,
     * or an `alias()` under its alias. A named table must declare the
     * `softDeletes` option, and the statement must read it by the time
     * it is built.
     */
    public withTrashed(...tables: readonly SoftDeleteTable[]): SelectQueryBuilder<State>
    {
        return this.withSoftDeleteMode("withTrashed()", SoftDeleteMode.WithTrashed, tables);
    }

    /**
     * Reads only the retired rows of soft-delete tables: every one the
     * statement reads, or only the tables named. A table a join can fill
     * with nulls keeps its null-extended rows, told apart by its primary
     * key. With no table named, the statement must read a table with the
     * `softDeletes` option by the time it is built, or it is refused,
     * since no row of any other table is ever retired.
     */
    public onlyTrashed(...tables: readonly SoftDeleteTable[]): SelectQueryBuilder<State>
    {
        return this.withSoftDeleteMode("onlyTrashed()", SoftDeleteMode.OnlyTrashed, tables);
    }

    /** Declares a named window for `.over(name)`. */
    public window<Refs extends string>(name: string, spec: WindowSpec<Refs>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const select = this.requireSelectNode("window()");

        if (name.length === 0 || name.includes("\0"))
        {
            throw new QueryBuildError("a window name must be a non-empty name without NUL characters");
        }

        if (select.windows.some((window) => window.name === name))
        {
            throw new QueryBuildError(`the query already declares a window called '${name}'`);
        }

        const resolved = WindowExpression.resolveWindow(spec);

        if (resolved.over.kind !== "window_spec")
        {
            throw new QueryBuildError("window() takes a window specification, not a window name");
        }

        return this.deriveBuilder<AfterWhere<State, Refs>>({
            node: { ...select, windows: [...select.windows, { kind: "named_window", name, spec: resolved.over }] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, resolved.referencedAliases),
        });
    }

    // ------------------------------------------------------------------
    // Ordering and limits
    // ------------------------------------------------------------------

    public orderBy<Refs extends string>(...orders: readonly OrderExpression<Refs>[]): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        return this.orderWith<AfterWhere<State, Refs>>("orderBy", orders, false);
    }

    /** Replaces the ordering. */
    public reorder<Refs extends string>(...orders: readonly OrderExpression<Refs>[]): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        return this.orderWith<AfterWhere<State, Refs>>("reorder", orders, true);
    }

    /** Newest first by the given column — or, with none given, by the first source's declared `createdAt` property. */
    public latest<Refs extends string = never>(column?: Expression<unknown, Refs, boolean>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const ordered = column === undefined ? this.inferredCreatedAt("latest()") : column;

        return this.orderWith<AfterWhere<State, Refs>>("latest", [ordered.desc()], true);
    }

    /** Oldest first — the mirror of `latest()`. */
    public oldest<Refs extends string = never>(column?: Expression<unknown, Refs, boolean>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const ordered = column === undefined ? this.inferredCreatedAt("oldest()") : column;

        return this.orderWith<AfterWhere<State, Refs>>("oldest", [ordered.asc()], true);
    }

    public inRandomOrder(): SelectQueryBuilder<State>
    {
        return this.orderWith<State>("inRandomOrder", [random().asc()], true);
    }

    public limit(count: number): SelectQueryBuilder<State>
    {
        return this.deriveBuilder<State>({ node: { ...this.rawNode, limit: QueryOptionValidator.requireNonNegativeSafeInteger(count, "limit") } });
    }

    public offset(count: number): SelectQueryBuilder<State>
    {
        return this.deriveBuilder<State>({ node: { ...this.rawNode, offset: QueryOptionValidator.requireNonNegativeSafeInteger(count, "offset") } });
    }

    // ------------------------------------------------------------------
    // Conditional clauses and reuse
    // ------------------------------------------------------------------

    /** Applies the callback when `condition` holds — a boolean, never a truthiness test: `when(0, …)` and `when("", …)` are refused. */
    public when(condition: boolean, callback: (query: SelectQueryBuilder<State>) => SelectQueryBuilder<State>): SelectQueryBuilder<State>
    {
        return QueryOptionValidator.requireBoolean(condition, "when()") ? callback(this) : this;
    }

    /** The mirror of `when()`: applies the callback when `condition` does NOT hold. */
    public unless(condition: boolean, callback: (query: SelectQueryBuilder<State>) => SelectQueryBuilder<State>): SelectQueryBuilder<State>
    {
        return QueryOptionValidator.requireBoolean(condition, "unless()") ? this : callback(this);
    }

    /** Runs the callback with the narrowed value when it is neither `null` nor `undefined` — an optional parameter's natural shape. */
    public whenPresent<Value>(
        value: Value | null | undefined,
        callback: (query: SelectQueryBuilder<State>, value: NonNullable<Value>) => SelectQueryBuilder<State>
    ): SelectQueryBuilder<State>
    {
        return value === null || value === undefined ? this : callback(this, value);
    }

    /** The mirror of `whenPresent()`: runs the callback when the value IS `null` or `undefined`. */
    public whenAbsent(value: unknown, callback: (query: SelectQueryBuilder<State>) => SelectQueryBuilder<State>): SelectQueryBuilder<State>
    {
        return value === null || value === undefined ? callback(this) : this;
    }

    /** Applies a plain function to the builder — the reuse primitive; there are no scopes and no `clone()`. */
    public pipe<Next extends QueryState>(transform: (query: SelectQueryBuilder<State>) => SelectQueryBuilder<Next>): SelectQueryBuilder<Next>
    {
        return transform(this);
    }

    /** Calls a side-effect function with the builder and returns the builder unchanged. */
    public tap(sideEffect: (query: SelectQueryBuilder<State>) => void): SelectQueryBuilder<State>
    {
        sideEffect(this);

        return this;
    }

    // ------------------------------------------------------------------
    // Set operations
    // ------------------------------------------------------------------

    public union<Other extends QueryState>(
        this: CompatibleRowsGuard<State, Other, SelectQueryBuilder<State>>,
        other: SelectQueryBuilder<Other>
    ): SelectQueryBuilder<AfterSetOperation<State, Other>>
    {
        return (this as unknown as SelectQueryBuilder<State>).combine<AfterSetOperation<State, Other>, Other>(SetOperator.Union, other);
    }

    public unionAll<Other extends QueryState>(
        this: CompatibleRowsGuard<State, Other, SelectQueryBuilder<State>>,
        other: SelectQueryBuilder<Other>
    ): SelectQueryBuilder<AfterSetOperation<State, Other>>
    {
        return (this as unknown as SelectQueryBuilder<State>).combine<AfterSetOperation<State, Other>, Other>(SetOperator.UnionAll, other);
    }

    public intersect<Other extends QueryState>(
        this: CompatibleRowsGuard<State, Other, SelectQueryBuilder<State>>,
        other: SelectQueryBuilder<Other>
    ): SelectQueryBuilder<AfterSetOperation<State, Other>>
    {
        return (this as unknown as SelectQueryBuilder<State>).combine<AfterSetOperation<State, Other>, Other>(SetOperator.Intersect, other);
    }

    public intersectAll<Other extends QueryState>(
        this: CompatibleRowsGuard<State, Other, SelectQueryBuilder<State>>,
        other: SelectQueryBuilder<Other>
    ): SelectQueryBuilder<AfterSetOperation<State, Other>>
    {
        return (this as unknown as SelectQueryBuilder<State>).combine<AfterSetOperation<State, Other>, Other>(SetOperator.IntersectAll, other);
    }

    public except<Other extends QueryState>(
        this: CompatibleRowsGuard<State, Other, SelectQueryBuilder<State>>,
        other: SelectQueryBuilder<Other>
    ): SelectQueryBuilder<AfterSetOperation<State, Other>>
    {
        return (this as unknown as SelectQueryBuilder<State>).combine<AfterSetOperation<State, Other>, Other>(SetOperator.Except, other);
    }

    public exceptAll<Other extends QueryState>(
        this: CompatibleRowsGuard<State, Other, SelectQueryBuilder<State>>,
        other: SelectQueryBuilder<Other>
    ): SelectQueryBuilder<AfterSetOperation<State, Other>>
    {
        return (this as unknown as SelectQueryBuilder<State>).combine<AfterSetOperation<State, Other>, Other>(SetOperator.ExceptAll, other);
    }

    // ------------------------------------------------------------------
    // Locks — a property of the compiled statement, not a routing
    // nature; the executing connection refuses one outside a transaction
    // ------------------------------------------------------------------

    public lockForUpdate(options: LockOptions = {}): SelectQueryBuilder<State>
    {
        return this.lock(LockStrength.Update, options);
    }

    public lockForNoKeyUpdate(options: LockOptions = {}): SelectQueryBuilder<State>
    {
        return this.lock(LockStrength.NoKeyUpdate, options);
    }

    public lockForShare(options: LockOptions = {}): SelectQueryBuilder<State>
    {
        return this.lock(LockStrength.Share, options);
    }

    public lockForKeyShare(options: LockOptions = {}): SelectQueryBuilder<State>
    {
        return this.lock(LockStrength.KeyShare, options);
    }

    // ------------------------------------------------------------------
    // Subqueries
    // ------------------------------------------------------------------

    /**
     * Names the query as a row source — for `from()`, any join, and
     * `with()` — its columns typed from its flat result. A joined query
     * with nothing selected has a nested shape, not a row, and cannot
     * be named.
     */
    public as<Alias extends string>(
        this: FlatRowGuard<State, SelectQueryBuilder<State>>,
        alias: Alias
    ): NamedQueryTable<Alias, FlatRowOf<State>, FlatFamiliesOf<State>, State["free"]>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        // The ONE lens cast beside `table()`: the runtime object carries
        // the column objects as own properties; the type names them.
        return builder.toNamedQuery(alias, { isRecursive: false }) as unknown as
            NamedQueryTable<Alias, FlatRowOf<State>, FlatFamiliesOf<State>, State["free"]>;
    }

    /** Exactly one selected column: a value-typed subquery for `in()`, comparisons and scalar select items. */
    public single(
        this: SingleColumnGuard<State, SelectQueryBuilder<State>>
    ): SubqueryExpression<SingleCellOf<State>, State["free"]> & SingleCiphertextMarkOf<State>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const items = builder.flatItems();

        if (items.length !== 1)
        {
            throw new QueryBuildError(`single() needs exactly one selected column — the query selects ${items.length}`);
        }

        const [item] = items;
        const subquery = new SubqueryExpression<SingleCellOf<State>, State["free"]>(builder.node, builder.freeAliases, {
            family: item.expression.family,
            decode: item.expression.decode,
            ...(item.expression.encryption === null ? {} : { encryption: item.expression.encryption }),
        });

        // The lens cast: the ciphertext mark is a phantom the state
        // decides; the runtime object carries the cipher facts either way.
        return subquery as SubqueryExpression<SingleCellOf<State>, State["free"]> & SingleCiphertextMarkOf<State>;
    }

    /** The runtime behind `as()` and `recursive()`; `as()` adds the flat-row type guard. */
    public toNamedQuery(alias: string, options: { readonly isRecursive: boolean }): NamedQueryLike
    {
        return NamedQuery.over(alias, this.node, this.flatItems(), this.freeAliases, options.isRecursive);
    }

    /** The runtime twin of `$free`: the aliases no source or CTE of this query provides. */
    public get freeAliases(): readonly string[]
    {
        const provided = new Set<string>([
            ...this.sources.map((source) => source.$alias),
            ...(this.rawNode.with?.ctes.map((cte) => cte.name) ?? []),
        ]);

        return this.referencedAliases.filter((alias) => provided.has(alias) === false);
    }

    public toSelectNode(): SelectStatementNode | SetOperationNode
    {
        return this.node;
    }

    // ------------------------------------------------------------------
    // Terminals
    // ------------------------------------------------------------------

    public async get(this: ExecutableGuard<State, SelectQueryBuilder<State>>): Promise<readonly ResultOf<State>[]>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        // The lens cast: the assembler hands back honest rows keyed by
        // property names; the state's row type narrows the view.
        return await builder.fetchRows(builder.node) as unknown as readonly ResultOf<State>[];
    }

    /** `limit 1`; `null` over zero rows. */
    public async first(this: ExecutableGuard<State, SelectQueryBuilder<State>>): Promise<ResultOf<State> | null>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const rows = await builder.fetchRows(builder.limit(1).node);

        return (rows.at(0) ?? null) as unknown as ResultOf<State> | null;
    }

    /**
     * `first()`, but zero rows is `RecordNotFoundError` — a mechanism
     * error, which the framework's default handler answers with a 404
     * at the HTTP boundary unless a userland mapping of it runs first.
     */
    public async firstOrFail(this: ExecutableGuard<State, SelectQueryBuilder<State>>): Promise<ResultOf<State>>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const limited = builder.limit(1);
        const compiled = limited.compile();
        const rows = await limited.assembled(compiled);
        const first = rows.at(0);

        if (first === undefined)
        {
            throw new RecordNotFoundError(compiled.statement.text);
        }

        return first as unknown as ResultOf<State>;
    }

    /** The first row's one value under the expression's decode — `limit 1`, exactly as `first()`; `EmptyResultError` over zero rows — a SQL NULL is a value. */
    public async value<Type, Refs extends string>(
        this: ExecutableGuard<AfterWhere<State, Refs>, SelectQueryBuilder<State>>,
        expression: Expression<Type, Refs, boolean>
    ): Promise<Type>
    {
        const builder = (this as unknown as SelectQueryBuilder<State>).limit(1);
        const item = SelectionResolver.itemFor(expression, "value");
        const compiled = builder.dependencies.services.grammar.compile(builder.projectedAs("value()", [item]), builder.compileOptions());
        const result = await builder.run(compiled);
        const cell = SingleValueExtractor.extract(result, compiled.statement.text);
        const [entry] = compiled.projection.visibleEntries();

        return await builder.dependencies.services.assembler.assembleCell(cell, entry) as unknown as Type;
    }

    /** One value per row under the expression's decode. */
    public async pluck<Type, Refs extends string>(
        this: ExecutableGuard<AfterWhere<State, Refs>, SelectQueryBuilder<State>>,
        expression: Expression<Type, Refs, boolean>
    ): Promise<readonly Type[]>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const item = SelectionResolver.itemFor(expression, "value");
        const rows = await builder.fetchRows(builder.projectedAs("pluck()", [item]));

        return rows.map((row) => row[item.key]) as unknown as readonly Type[];
    }

    /** `select count(*)` over the query — inline, or as a subquery when distinct, grouping, having, limits, a lock or a set operation change what a row is (a lock cannot sit beside an aggregate); decoded to `number` under the safe-integer guard. */
    public async count<Refs extends string = never>(
        this: ExecutableGuard<AfterWhere<State, Refs>, SelectQueryBuilder<State>>,
        expression?: Expression<unknown, Refs, boolean>
    ): Promise<number>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        return await builder.countRows(expression?.node ?? null);
    }

    /**
     * A server-side cursor over the query: rows arrive a batch at a
     * time and are handed out one at a time, so a result set larger
     * than memory is a `for await` loop rather than an array. LAZY —
     * nothing is acquired until the first pull — and the connection is
     * held for as long as the iteration lasts, which is what `chunk()`
     * exists to avoid when a consumer does slow work per row.
     *
     * A locking select cannot be streamed: the lock would be held for
     * the whole iteration, and the statement is refused outside a
     * transaction regardless.
     */
    public stream(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        options: StreamOptions = {}
    ): ResultStream<ResultOf<State>>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        // The lens cast again: the stream hands back honest rows keyed
        // by property names; the state's row type narrows the view.
        return builder.openStream(options) as unknown as ResultStream<ResultOf<State>>;
    }

    /**
     * Keyset batches that hold NO connection between them: each batch
     * is its own statement, keyed by the source table's primary key
     * (or by `by`, which must end in it). Right for slow per-row work
     * and for walks that outlive any sensible cursor lifetime; the
     * cost is a statement per batch and rows that may shift under a
     * walk that runs long. `ChunkBoundary.Fixed` pins the walk to the
     * rows that existed when it started, so a consumer inserting into
     * the same table still terminates.
     */
    public chunk(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        size: number,
        options?: ChunkOptions<State>
    ): AsyncGenerator<readonly ResultOf<State>[], void, undefined>;
    /** The callback form: returning `false` stops the walk. */
    public chunk(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        size: number,
        callback: (batch: readonly ResultOf<State>[]) => Promise<boolean | void> | boolean | void,
        options?: ChunkOptions<State>
    ): Promise<void>;
    public chunk(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        size: number,
        callbackOrOptions?: ((batch: readonly ResultOf<State>[]) => Promise<boolean | void> | boolean | void) | ChunkOptions<State>,
        trailingOptions?: ChunkOptions<State>
    ): AsyncGenerator<readonly ResultOf<State>[], void, undefined> | Promise<void>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const hasCallback = typeof callbackOrOptions === "function";
        const chunker = new KeysetChunker(
            builder.keysetContext("chunk()"),
            QueryOptionValidator.requirePositiveSafeInteger(size, "size"),
            KeysetChunker.resolveOptions((hasCallback ? trailingOptions : callbackOrOptions) ?? {})
        );

        if (hasCallback === false)
        {
            return chunker.batches() as AsyncGenerator<readonly ResultOf<State>[], void, undefined>;
        }

        return chunker.each(callbackOrOptions as (batch: readonly DatabaseRow[]) => Promise<boolean | void> | boolean | void);
    }

    /**
     * One keyset page: the query's own ordering is the keyset, the
     * first source's primary key — and, under an inner or cross join,
     * the joined table's — is appended as the tie-breaker unless the
     * ordering already ends in it, and the page carries the cursors to
     * walk on from either end. Every ordering expression must be one
     * that can never be NULL, judged against the join shape.
     *
     * Two forms. With an options bag the page is what the bag describes
     * — a `Page`, and a refused cursor is `InvalidCursorError` or
     * `CursorDirectionError`. With a request, how the client asked is
     * read first — its size and its `after` or `before` cursor,
     * against the app's pagination settings — and the result is a
     * `LinkedPage` whose links continue the walk from that request.
     * The order is fixed: the request's parameters are judged before
     * the walk is (a bad number or both cursors is the ordinary 422,
     * and no statement runs), and the walk's shape is judged before
     * its token is decoded. A cursor the codec refuses becomes
     * `InvalidCursorException` — a 400 whose `cause` is the refusal —
     * and a cursor accepted but sent in the wrong direction becomes
     * the same class with a message naming the request's own
     * parameters.
     */
    public paginate(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        options: PaginateOptions
    ): Promise<Page<ResultOf<State>>>;
    public paginate(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        request: HttpRequest,
        options?: RequestPaginateOptions
    ): Promise<LinkedPage<ResultOf<State>>>;
    public async paginate(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        requestOrOptions: HttpRequest | PaginateOptions,
        requestOptions: RequestPaginateOptions = {}
    ): Promise<Page<ResultOf<State>>>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        if (PaginationRequestReader.isHttpRequest(requestOrOptions) === false)
        {
            const paginator = new KeysetPaginator(builder.keysetContext("paginate()"), "paginate()");

            return await paginator.paginate(requestOrOptions) as unknown as Page<ResultOf<State>>;
        }

        return await builder.paginateForRequest(requestOrOptions, requestOptions) as unknown as LinkedPage<ResultOf<State>>;
    }

    /**
     * The offset fallback, for the page-number UI keyset pagination
     * cannot express. Its costs are the documented ones: a deep page
     * makes the server walk and discard every row before it, and rows
     * inserted or removed between pages shift the window. `withTotal`
     * adds the query's own `count()`.
     *
     * Two forms, as `paginate()` has. With a request, the page number
     * and size are read against the app's pagination settings — a bad
     * value is the ordinary 422, before any statement — and the result
     * is a `LinkedOffsetPage`, linked from that request and able to
     * name the URL of any page.
     */
    public paginateByOffset(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        options: OffsetPaginateOptions
    ): Promise<OffsetPage<ResultOf<State>>>;
    public paginateByOffset(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        request: HttpRequest,
        options?: OffsetPageRequestOptions
    ): Promise<LinkedOffsetPage<ResultOf<State>>>;
    public async paginateByOffset(
        this: ExecutableGuard<State, SelectQueryBuilder<State>>,
        requestOrOptions: HttpRequest | OffsetPaginateOptions,
        requestOptions: OffsetPageRequestOptions = {}
    ): Promise<OffsetPage<ResultOf<State>>>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;

        if (PaginationRequestReader.isHttpRequest(requestOrOptions) === false)
        {
            const paginator = new KeysetPaginator(builder.keysetContext("paginateByOffset()"), "paginateByOffset()");

            return await paginator.paginateByOffset(requestOrOptions, () => builder.countRows(null)) as unknown as OffsetPage<ResultOf<State>>;
        }

        return await builder.paginateByOffsetForRequest(requestOrOptions, requestOptions) as unknown as LinkedOffsetPage<ResultOf<State>>;
    }

    /**
     * The request form of `paginate()`: the request read into a page
     * request (its 422s fire here, before the walk exists), the walk
     * run with the cursor it carried, and the page linked from the
     * request. The cursor errors the walk throws are translated to the
     * one client-facing class; everything else — a shape refusal, a
     * driver failure — is the caller's, unchanged.
     */
    private async paginateForRequest(request: HttpRequest, options: RequestPaginateOptions): Promise<LinkedPage<DatabaseRow>>
    {
        const pageRequest = await this.dependencies.services.paginationRequestReader.readKeyset(request, options);
        const paginator = new KeysetPaginator(this.keysetContext("paginate()"), "paginate()");
        const paginateOptions: PaginateOptions = {
            size: pageRequest.size,
            ...(pageRequest.after === null ? {} : { after: pageRequest.after }),
            ...(pageRequest.before === null ? {} : { before: pageRequest.before }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.scope === undefined ? {} : { scope: options.scope }),
        };

        try
        {
            return pageRequest.withLinks(await paginator.paginate(paginateOptions));
        }
        catch (walkFailure)
        {
            throw SelectQueryBuilder.translateCursorFailure(walkFailure, pageRequest);
        }
    }

    private async paginateByOffsetForRequest(request: HttpRequest, options: OffsetPageRequestOptions): Promise<LinkedOffsetPage<DatabaseRow>>
    {
        const pageRequest = await this.dependencies.services.paginationRequestReader.readOffset(request, options);
        const paginator = new KeysetPaginator(this.keysetContext("paginateByOffset()"), "paginateByOffset()");
        const page = await paginator.paginateByOffset(
            { page: pageRequest.page, size: pageRequest.size, withTotal: pageRequest.withTotal },
            () => this.countRows(null)
        );

        return pageRequest.withLinks(page);
    }

    /**
     * A refused cursor as the client is told about it. The codec's
     * refusal keeps its fixed, detail-free message and travels only as
     * the `cause`; a cursor the codec ACCEPTED but which was sent in
     * the wrong direction is named by the request's own parameter
     * names, which is safe to say — the token was genuine.
     */
    private static translateCursorFailure(walkFailure: unknown, pageRequest: KeysetPageRequest): unknown
    {
        if (walkFailure instanceof CursorDirectionError)
        {
            const { parameters } = pageRequest;
            const givenAs = walkFailure.givenAs === "after" ? parameters.after : parameters.before;
            const sendAs = walkFailure.mintedAs === "after" ? parameters.after : parameters.before;
            const mintedAs = walkFailure.mintedAs === "after" ? "next" : "previous";

            return new InvalidCursorException(
                `The cursor in '${givenAs}' was issued as a ${mintedAs} cursor: send it as '${sendAs}'.`,
                { cause: walkFailure }
            );
        }

        if (walkFailure instanceof InvalidCursorError)
        {
            return new InvalidCursorException(undefined, { cause: walkFailure });
        }

        return walkFailure;
    }

    public async exists(this: ExecutableGuard<State, SelectQueryBuilder<State>>): Promise<boolean>
    {
        return await (this as unknown as SelectQueryBuilder<State>).existence(false);
    }

    public async notExists(this: ExecutableGuard<State, SelectQueryBuilder<State>>): Promise<boolean>
    {
        return await (this as unknown as SelectQueryBuilder<State>).existence(true);
    }

    /**
     * The splice protocol: the statement written into an enclosing
     * template, aliased by output key, its binds continuing the shared
     * numbering.
     *
     * A terminal though it executes nothing: this is where a
     * description that could still be extended becomes fixed text and
     * binds inside someone else's statement. Nothing chains from it,
     * and from here the enclosing statement owns compilation, routing
     * and execution — a builder derived from this one afterwards is a
     * different query, and the template has already written this one.
     * It carries no `ExecutableGuard` for the same reason: the outer
     * statement supplies the scope a free reference resolves in, so a
     * correlated subquery splices exactly where it could not execute.
     *
     * A lock travels with the text: the grammar records any lock clause
     * it writes on the shared sink, the enclosing compiler carries it
     * onto the compiled statement, and the connection that runs that
     * statement refuses it outside a transaction — so a template can be
     * inspected freely and is judged where it executes, never here.
     */
    public [SPLICE_INTO](sink: SpliceSink, _dialect: SqlDialect): void
    {
        this.dependencies.services.grammar.spliceStatement(this.node, sink, this.dependencies.services.statementClock());
    }

    // ------------------------------------------------------------------
    // StatementBuilder
    // ------------------------------------------------------------------

    protected override compile(): CompiledQuery
    {
        return this.dependencies.services.grammar.compile(this.node, this.compileOptions());
    }

    protected override statementNode(): StatementNode
    {
        return this.node;
    }

    // ------------------------------------------------------------------
    // Internal workflow
    // ------------------------------------------------------------------

    private deriveBuilder<Next extends QueryState>(patch: Partial<SelectShape>): SelectQueryBuilder<Next>
    {
        return new SelectQueryBuilder<Next>(this.dependencies, {
            node: patch.node ?? this.rawNode,
            sources: patch.sources ?? this.sources,
            selectedItems: patch.selectedItems === undefined ? this.selectedItems : patch.selectedItems,
            referencedAliases: patch.referencedAliases ?? this.referencedAliases,
            softDeleteScope: patch.softDeleteScope ?? this.softDeleteScope,
        });
    }

    /** Every clause but ordering and limits applies to a select; a set operation is combined sides. */
    private requireSelectNode(clause: string): SelectStatementNode
    {
        return SelectQueryBuilder.requireSelect(this.rawNode, clause);
    }

    /** `requireSelectNode` for an outward read: the select as it runs, read filter included. */
    private requireAssembledSelectNode(verb: string): SelectStatementNode
    {
        return SelectQueryBuilder.requireSelect(this.node, verb);
    }

    private static requireSelect(node: SelectStatementNode | SetOperationNode, clause: string): SelectStatementNode
    {
        if (node.kind !== "select")
        {
            throw new QueryBuildError(
                `${clause} applies to a select — a set operation takes only ordering, limit and offset; apply it to a side before combining`
            );
        }

        return node;
    }

    private withSoftDeleteMode(verb: string, mode: SoftDeleteMode, tables: readonly SoftDeleteTable[]): SelectQueryBuilder<State>
    {
        this.requireSelectNode(verb);

        return this.deriveBuilder<State>({ softDeleteScope: this.softDeleteScope.withMode(verb, mode, tables) });
    }

    private join<Next extends QueryState>(
        joinKind: JoinKind,
        lateral: boolean,
        source: SourceLike,
        on: Expression<boolean | null, string, boolean> | null
    ): SelectQueryBuilder<Next>
    {
        const select = this.requireSelectNode("a join");

        return this.deriveBuilder<Next>({
            node: {
                ...select,
                joins: [...select.joins, { kind: "join", joinKind, lateral, source: source.$toSourceNode(), on: on?.node ?? null }],
            },
            sources: [...this.sources, source],
            referencedAliases: Expression.mergeAliases(this.referencedAliases, on?.referencedAliases ?? [], source.$freeAliases),
        });
    }

    private replaceSelection<Next extends QueryState>(existing: readonly SelectedItem[], items: readonly unknown[]): SelectQueryBuilder<Next>
    {
        const select = this.requireSelectNode("select()");
        const additions = SelectionResolver.resolve(items, "select()");
        const merged = [...existing, ...additions];

        SelectionResolver.requireDistinctKeys(merged, "the select list");

        return this.deriveBuilder<Next>({
            node: { ...select, projection: merged.map((item) => SelectionResolver.projectionItemOf(item)) },
            selectedItems: merged,
            referencedAliases: Expression.mergeAliases(
                this.referencedAliases,
                ...additions.map((item) => item.expression.referencedAliases)
            ),
        });
    }

    private orderWith<Next extends QueryState>(verb: string, orders: readonly OrderExpression<string>[], replace: boolean): SelectQueryBuilder<Next>
    {
        // The runtime twin of the parameter type, for JavaScript callers and casts: a bare column or value here
        // would otherwise surface as a TypeError from the grammar — the one failure that is not a DatabaseError.
        for (const order of orders)
        {
            if (order instanceof OrderExpression === false)
            {
                throw new QueryBuildError(`${verb}() takes ordering expressions — received ${SelectQueryBuilder.describeNonOrder(order)}`);
            }
        }

        const orderNodes = orders.map((order) => order.node);

        return this.deriveBuilder<Next>({
            node: { ...this.rawNode, orderBy: replace ? orderNodes : [...this.rawNode.orderBy, ...orderNodes] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, ...orders.map((order) => order.referencedAliases)),
        });
    }

    private inferredCreatedAt(verb: string): ColumnExpression
    {
        const createdAt = this.sources.at(0)?.$columns.find((column) => column.$column === "createdAt");

        if (createdAt === undefined)
        {
            throw new QueryBuildError(`${verb} needs a column — the first source declares no createdAt property to infer one from`);
        }

        return createdAt;
    }

    private combine<Next extends QueryState, Other extends QueryState>(operator: SetOperator, other: SelectQueryBuilder<Other>): SelectQueryBuilder<Next>
    {
        const encryptionGuard = SelectQueryBuilder.encryptedSetOperationGuardFor(operator);

        if (encryptionGuard !== null)
        {
            SelectQueryBuilder.requireUnencryptedProjection(encryptionGuard.verb, this.node, encryptionGuard.consequence);
            SelectQueryBuilder.requireUnencryptedProjection(encryptionGuard.verb, other.node, encryptionGuard.consequence);
        }

        // Each side's filter is its own, so the sides go in assembled and
        // the compound starts from the default scope; withTrashed() on
        // the compound is refused like any clause but ordering and limits.
        return this.deriveBuilder<Next>({
            node: { kind: "set_operation", with: null, operator, left: this.node, right: other.node, orderBy: [], limit: null, offset: null },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, other.freeAliases),
            softDeleteScope: SoftDeleteScope.LIVE,
        });
    }

    private lock(strength: LockStrength, options: LockOptions): SelectQueryBuilder<State>
    {
        const select = this.requireSelectNode("a row lock");
        const isNoWait = "noWait" in options && options.noWait === true;
        const isSkipLocked = "skipLocked" in options && options.skipLocked === true;

        if (isNoWait && isSkipLocked)
        {
            throw new QueryBuildError("noWait and skipLocked cannot combine — Postgres refuses the pair; choose one");
        }

        const wait = isNoWait ? LockWait.NoWait : isSkipLocked ? LockWait.SkipLocked : LockWait.Wait;

        return this.deriveBuilder<State>({
            node: { ...select, lock: { kind: "lock", strength, wait, of: (options.of ?? []).map((table) => table.$alias) } },
        });
    }

    /** The select list as a row: the recorded items, or — with nothing selected over one source — that source's columns. */
    private flatItems(): readonly SelectedItem[]
    {
        if (this.selectedItems !== null)
        {
            return this.selectedItems;
        }

        const [only] = this.sources;

        if (only === undefined || this.sources.length !== 1)
        {
            throw new QueryBuildError(
                "a joined query with nothing selected has a nested shape and no flat row — select the columns it should expose"
            );
        }

        return only.$columns.map((column) => ({ key: column.$column, expression: column, hidden: false }));
    }

    private projectedAs(verb: string, items: readonly SelectedItem[]): SelectStatementNode
    {
        return { ...this.requireAssembledSelectNode(verb), projection: items.map((item) => SelectionResolver.projectionItemOf(item)) };
    }

    // ------------------------------------------------------------------
    // The equality and grouping refusal for encrypted columns: ciphertext
    // is randomised per encryption, so equal plaintexts never compare
    // equal at the server — a distinct, a group or a set operation that
    // compares rows is valid SQL with a silently wrong answer.
    // ------------------------------------------------------------------

    /** What an ordering verb was handed instead of an ordering: the common slip is a column or expression with no direction. */
    private static describeNonOrder(received: unknown): string
    {
        if (received instanceof Expression)
        {
            const subject = "$column" in received && typeof received.$column === "string" && "$table" in received && typeof received.$table === "string"
                ? `the column '${received.$table}.${received.$column}'`
                : "an expression";

            return `${subject} with no direction; call .asc() or .desc() on it`;
        }

        return `${DatabaseValueDomain.describe(received)}; order by a column or expression with .asc() or .desc() called on it`;
    }

    private static requireUnencryptedExpressions(verb: string, expressions: readonly AnyExpression[], consequence: string): void
    {
        const encrypted = expressions.find((expression) => expression.family === ColumnFamily.Encrypted);

        if (encrypted !== undefined)
        {
            throw SelectQueryBuilder.dedupeRefusal(verb, Expression.describeEncrypted(encrypted), consequence);
        }
    }

    private static requireUnencryptedProjection(verb: string, node: SelectStatementNode | SetOperationNode, consequence: string): void
    {
        const encrypted = SelectQueryBuilder.projectedCellsOf(node).find((cell) => cell.family === ColumnFamily.Encrypted);

        if (encrypted !== undefined)
        {
            throw SelectQueryBuilder.dedupeRefusal(verb, `the encrypted column '${encrypted.name}'`, consequence);
        }
    }

    private static dedupeRefusal(verb: string, subject: string, consequence: string): QueryBuildError
    {
        return new QueryBuildError(`${verb} cannot use ${subject} — ciphertext is randomised per encryption, so equal plaintexts ${consequence}`);
    }

    /** Every set operation that compares rows; only UNION ALL concatenates its inputs without testing equality. */
    private static encryptedSetOperationGuardFor(
        operator: SetOperator
    ): { readonly verb: string; readonly consequence: string } | null
    {
        switch (operator)
        {
            case SetOperator.Union:
                return {
                    verb: "union()",
                    consequence: "never collapse into one row; use unionAll(), or leave the column out of the select list",
                };
            case SetOperator.Intersect:
            case SetOperator.IntersectAll:
                return {
                    verb: operator === SetOperator.Intersect ? "intersect()" : "intersectAll()",
                    consequence: "do not compare equal and the operation cannot reliably retain matching plaintexts; leave the column out of the select list",
                };
            case SetOperator.Except:
            case SetOperator.ExceptAll:
                return {
                    verb: operator === SetOperator.Except ? "except()" : "exceptAll()",
                    consequence: "do not compare equal and the operation cannot reliably exclude matching plaintexts; leave the column out of the select list",
                };
            case SetOperator.UnionAll:
                return null;
            default:
                return SelectQueryBuilder.unknownSetOperator(operator);
        }
    }

    private static unknownSetOperator(operator: never): never
    {
        throw new QueryBuildError(`unknown set operator '${String(operator)}'`);
    }

    /** Every cell a statement projects, down to the leaves of a set operation: the select list, or the sources' declared columns when nothing was selected. */
    private static projectedCellsOf(node: SelectStatementNode | SetOperationNode): readonly { readonly name: string; readonly family: ColumnFamily }[]
    {
        if (node.kind === "set_operation")
        {
            return [...SelectQueryBuilder.projectedCellsOf(node.left), ...SelectQueryBuilder.projectedCellsOf(node.right)];
        }

        if (node.projection !== null)
        {
            return node.projection.filter((item) => item.hidden === false).map((item) => ({ name: item.outputKey, family: item.family }));
        }

        const sources = node.from === null ? [] : [node.from, ...node.joins.map((join) => join.source)];

        return sources.flatMap((source) => SelectQueryBuilder.sourceCellsOf(source));
    }

    private static sourceCellsOf(source: SourceNode): readonly { readonly name: string; readonly family: ColumnFamily }[]
    {
        switch (source.kind)
        {
            case "table":
                return source.columns.map((column) => ({ name: column.property, family: column.family }));
            case "values":
                return source.columns.map((column) => ({ name: column.name, family: column.family }));
            case "subquery_source":
                return source.statement.kind === "select" || source.statement.kind === "set_operation"
                    ? SelectQueryBuilder.projectedCellsOf(source.statement)
                    : [];
            default:
                return SelectQueryBuilder.unknownSource(source);
        }
    }

    private static unknownSource(source: never): never
    {
        throw new QueryBuildError(`unknown source kind '${String((source as { readonly kind?: unknown }).kind)}'`);
    }

    /**
     * What a keyset walk is built from. A set operation is refused: it
     * has no `where` for the walk's own comparison to narrow, and its
     * sides are separate queries with no shared key.
     */
    private keysetContext(verb: string): KeysetContext
    {
        return {
            dependencies: this.dependencies,
            node: this.requireAssembledSelectNode(verb),
            sources: this.sources,
            selectedItems: this.selectedItems,
        };
    }

    private openStream(options: StreamOptions): ResultStream<DatabaseRow>
    {
        const batchSize = options.batchSize === undefined
            ? SelectQueryBuilder.DEFAULT_STREAM_BATCH_SIZE
            : QueryOptionValidator.requirePositiveSafeInteger(options.batchSize, "batchSize");
        const idleTimeoutMs = options.idleTimeoutMs === undefined
            ? this.dependencies.services.settings.streamIdleTimeoutMs
            : QueryOptionValidator.requireTimerDelayOrNull(options.idleTimeoutMs, "idleTimeoutMs");
        const compiled = this.dependencies.services.grammar.compile(this.node, this.compileOptions());

        // The lock fact is the compiled statement's, exactly as the
        // connection judges it — a lock nested in a CTE or a subquery
        // counts, and a stream never passes through the connection's
        // own refusal, so it is judged here.
        if (compiled.statement.declaredLock !== undefined)
        {
            throw new QueryBuildError(
                "a locking select cannot be streamed — the lock would be held for as long as the consumer iterates, and a " +
                "locking statement is refused outside a transaction anyway; read the rows with get() inside the transaction"
            );
        }

        return new ResultStream({
            lease: this.dependencies.target.openStream(compiled.statement, this.nature, { batchSize, idleTimeoutMs }),
            projection: compiled.projection,
            assembler: this.dependencies.services.assembler,
            connectionName: this.dependencies.target.connectionName,
            statementDescription: { sql: compiled.statement.text, parameterCount: compiled.statement.parameters.length },
            idleTimeoutMs,
            slowQueryThresholdMs: this.dependencies.services.settings.slowQueryThresholdMs,
        });
    }

    /** `select count(*)` over the query, decoded under the safe-integer guard — one owner for `count()` and an offset page's total. */
    private async countRows(countArgument: ExpressionNode | null): Promise<number>
    {
        const compiled = this.dependencies.services.grammar.compileCount(this.node, countArgument, this.compileOptions());
        const result = await this.run(compiled);
        const cell = SingleValueExtractor.extract(result, compiled.statement.text);

        return this.dependencies.services.assembler.decodeCell(cell, DeclaredDecode.Number) as number;
    }

    private async fetchRows(node: SelectStatementNode | SetOperationNode): Promise<readonly DatabaseRow[]>
    {
        return await this.assembled(this.dependencies.services.grammar.compile(node, this.compileOptions()));
    }

    private async assembled(compiled: CompiledQuery): Promise<readonly DatabaseRow[]>
    {
        const result = await this.run(compiled);
        return await this.dependencies.services.assembler.assemble(result, compiled.projection);
    }

    private async existence(negated: boolean): Promise<boolean>
    {
        const compiled = this.dependencies.services.grammar.compileExists(this.node, negated, this.compileOptions());
        const result = await this.run(compiled);

        return SingleValueExtractor.extract(result, compiled.statement.text) === true;
    }

    /** One execution on the target under the builder's declared nature; a lock the statement carries is the target connection's to refuse. */
    private async run(compiled: CompiledQuery): Promise<DriverQueryResult>
    {
        return await this.dependencies.target.execute(compiled.statement, this.nature);
    }
}
