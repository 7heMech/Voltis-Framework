import { AliasedExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { JoinKind } from "@voltis/modules/Database/Query/Ast/JoinKind";
import { LockOutsideTransactionError } from "@voltis/modules/Database/Errors/LockOutsideTransactionError";
import { LockStrength } from "@voltis/modules/Database/Types/LockStrength";
import { LockWait } from "@voltis/modules/Database/Query/Ast/LockWait";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { NamedQuery } from "@voltis/modules/Database/Query/Builders/NamedQuery";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import { SetOperator } from "@voltis/modules/Database/Query/Ast/SetOperator";
import { SingleValueExtractor } from "@voltis/modules/Database/Internal/SingleValueExtractor";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import { SubqueryExpression } from "@voltis/modules/Database/Query/Expressions/SubqueryExpression";
import { WindowExpression } from "@voltis/modules/Database/Query/Expressions/WindowExpression";
import { random } from "@voltis/modules/Database/Query/Helpers/random";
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
} from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type {
    AddSelectGuard,
    CompatibleRowsGuard,
    DuplicateKeyGuard,
    ExecutableGuard,
    FlatRowGuard,
    SingleCellOf,
    SingleColumnGuard,
} from "@voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
import type { AnyExpression } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { FlatFamiliesOf, FlatRowOf, ResultOf } from "@voltis/modules/Database/Query/Builders/Types/QueryResult";
import type { LockOptions } from "@voltis/modules/Database/Query/Builders/Types/LockOptions";
import type { NamedQueryLike } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { NamedQueryTable } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryColumns";
import type { OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ProjectionItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { QueryState } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { SelectStatementNode, SetOperationNode, StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SelectShape } from "@voltis/modules/Database/Query/Builders/Types/SelectShape";
import type { Selectable } from "@voltis/modules/Database/Query/Expressions/Types/Selectable";
import type { SelectedItem } from "@voltis/modules/Database/Query/Builders/Types/SelectedItem";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";
import type { WindowSpec } from "@voltis/modules/Database/Query/Expressions/Types/WindowSpec";
import type { WithNode } from "@voltis/modules/Database/Query/Ast/SourceNode";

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
 * work at the call site. The runtime backs every guard with its own
 * refusal (`QueryBuildError`, or the grammar's scope check) for
 * JavaScript callers.
 *
 * Routing nature is DECLARED: a select reads; a locking select writes
 * and is refused outside a transaction before any socket is touched.
 */
export class SelectQueryBuilder<State extends QueryState> extends StatementBuilder implements SqlSpliceable
{
    public declare readonly $state: State;
    public declare readonly $free: State["free"];

    public readonly node: SelectStatementNode | SetOperationNode;

    private readonly sources: readonly SourceLike[];
    private readonly selectedItems: readonly SelectedItem[] | null;
    private readonly referencedAliases: readonly string[];

    public constructor(dependencies: QueryBuilderDependencies, shape: SelectShape)
    {
        super(dependencies);
        this.node = shape.node;
        this.sources = shape.sources;
        this.selectedItems = shape.selectedItems;
        this.referencedAliases = shape.referencedAliases;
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
            node: { ...select, where: SelectQueryBuilder.conjoin(select.where, condition.node) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
        });
    }

    public groupBy<Refs extends string>(...expressions: readonly Expression<unknown, Refs, boolean>[]): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const select = this.requireSelectNode("groupBy()");

        return this.deriveBuilder<AfterWhere<State, Refs>>({
            node: { ...select, groupBy: [...select.groupBy, ...expressions.map((expression) => expression.node)] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, ...expressions.map((expression) => expression.referencedAliases)),
        });
    }

    public having<Refs extends string>(condition: Expression<boolean | null, Refs, boolean>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const select = this.requireSelectNode("having()");

        return this.deriveBuilder<AfterWhere<State, Refs>>({
            node: { ...select, having: SelectQueryBuilder.conjoin(select.having, condition.node) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
        });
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
        return this.orderWith<AfterWhere<State, Refs>>(orders, false);
    }

    /** Replaces the ordering. */
    public reorder<Refs extends string>(...orders: readonly OrderExpression<Refs>[]): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        return this.orderWith<AfterWhere<State, Refs>>(orders, true);
    }

    /** Newest first by the given column — or, with none given, by the first source's declared `createdAt` property. */
    public latest<Refs extends string = never>(column?: Expression<unknown, Refs, boolean>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const ordered = column === undefined ? this.inferredCreatedAt("latest()") : column;

        return this.orderWith<AfterWhere<State, Refs>>([ordered.desc()], true);
    }

    /** Oldest first — the mirror of `latest()`. */
    public oldest<Refs extends string = never>(column?: Expression<unknown, Refs, boolean>): SelectQueryBuilder<AfterWhere<State, Refs>>
    {
        const ordered = column === undefined ? this.inferredCreatedAt("oldest()") : column;

        return this.orderWith<AfterWhere<State, Refs>>([ordered.asc()], true);
    }

    public inRandomOrder(): SelectQueryBuilder<State>
    {
        return this.orderWith<State>([random().asc()], true);
    }

    public limit(count: number): SelectQueryBuilder<State>
    {
        return this.deriveBuilder<State>({ node: { ...this.node, limit: QueryOptionValidator.requireNonNegativeSafeInteger(count, "limit") } });
    }

    public offset(count: number): SelectQueryBuilder<State>
    {
        return this.deriveBuilder<State>({ node: { ...this.node, offset: QueryOptionValidator.requireNonNegativeSafeInteger(count, "offset") } });
    }

    // ------------------------------------------------------------------
    // Conditional clauses and reuse
    // ------------------------------------------------------------------

    /** Runs the callback with the narrowed value when it is not `null` (nor `undefined`, which the types already reject). */
    public when<Value>(
        value: Value | null,
        callback: (query: SelectQueryBuilder<State>, value: Value) => SelectQueryBuilder<State>
    ): SelectQueryBuilder<State>
    {
        return value === null || value === undefined ? this : callback(this, value);
    }

    /** The mirror of `when()`: runs the callback when the value IS `null`. */
    public unless(
        value: unknown,
        callback: (query: SelectQueryBuilder<State>) => SelectQueryBuilder<State>
    ): SelectQueryBuilder<State>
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
    // Locks — write-natured, refused outside a transaction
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
    public single(this: SingleColumnGuard<State, SelectQueryBuilder<State>>): SubqueryExpression<SingleCellOf<State>, State["free"]>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const items = builder.flatItems();

        if (items.length !== 1)
        {
            throw new QueryBuildError(`single() needs exactly one selected column — the query selects ${items.length}`);
        }

        const [item] = items;

        return new SubqueryExpression<SingleCellOf<State>, State["free"]>(builder.node, builder.freeAliases, {
            family: item.expression.family,
            decode: item.expression.decode,
        });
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
            ...(this.node.with?.ctes.map((cte) => cte.name) ?? []),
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

    /** `first()`, but zero rows is `RecordNotFoundError` — a mechanism error; the HTTP mapping is a userland handler's. */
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

    /** The first row's one value under the expression's decode; `EmptyResultError` over zero rows — a SQL NULL is a value. */
    public async value<Type, Refs extends string>(
        this: ExecutableGuard<AfterWhere<State, Refs>, SelectQueryBuilder<State>>,
        expression: Expression<Type, Refs, boolean>
    ): Promise<Type>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const item = SelectQueryBuilder.itemFor(expression, "value");
        const compiled = builder.dependencies.services.grammar.compile(builder.projectedAs([item]));
        const result = await builder.run(compiled, { carriesLock: builder.carriesLock });
        const cell = SingleValueExtractor.extract(result, compiled.statement.text);

        return builder.dependencies.services.assembler.decodeCell(cell, item.expression.decode) as unknown as Type;
    }

    /** One value per row under the expression's decode. */
    public async pluck<Type, Refs extends string>(
        this: ExecutableGuard<AfterWhere<State, Refs>, SelectQueryBuilder<State>>,
        expression: Expression<Type, Refs, boolean>
    ): Promise<readonly Type[]>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const item = SelectQueryBuilder.itemFor(expression, "value");
        const rows = await builder.fetchRows(builder.projectedAs([item]));

        return rows.map((row) => row[item.key]) as unknown as readonly Type[];
    }

    /** `select count(*)` over the query — inline, or as a subquery when distinct, grouping, having, limits, a lock or a set operation change what a row is (a lock cannot sit beside an aggregate); decoded to `number` under the safe-integer guard. */
    public async count<Refs extends string = never>(
        this: ExecutableGuard<AfterWhere<State, Refs>, SelectQueryBuilder<State>>,
        expression?: Expression<unknown, Refs, boolean>
    ): Promise<number>
    {
        const builder = this as unknown as SelectQueryBuilder<State>;
        const compiled = builder.dependencies.services.grammar.compileCount(builder.node, expression?.node ?? null);
        const result = await builder.run(compiled, { carriesLock: builder.carriesLock });
        const cell = SingleValueExtractor.extract(result, compiled.statement.text);

        return builder.dependencies.services.assembler.decodeCell(cell, DeclaredDecode.Number) as number;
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
     * The one thing the handover cannot pass on is the lock's
     * transaction requirement — a template is never parsed to guess
     * intent, so once the text is written nothing downstream can see
     * the lock. The refusal fires here or nowhere.
     */
    public [SPLICE_INTO](sink: SpliceSink, _dialect: SqlDialect): void
    {
        this.requireTransactionForLock();
        this.dependencies.services.grammar.spliceStatement(this.node, sink);
    }

    // ------------------------------------------------------------------
    // StatementBuilder
    // ------------------------------------------------------------------

    protected override compile(): CompiledQuery
    {
        return this.dependencies.services.grammar.compile(this.node);
    }

    protected override statementNode(): StatementNode
    {
        return this.node;
    }

    protected override get nature(): ConnectionSide
    {
        return this.carriesLock ? ConnectionSide.Write : ConnectionSide.Read;
    }

    // ------------------------------------------------------------------
    // Internal workflow
    // ------------------------------------------------------------------

    private get carriesLock(): boolean
    {
        return this.node.kind === "select" && this.node.lock !== null;
    }

    private deriveBuilder<Next extends QueryState>(patch: Partial<SelectShape>): SelectQueryBuilder<Next>
    {
        return new SelectQueryBuilder<Next>(this.dependencies, {
            node: patch.node ?? this.node,
            sources: patch.sources ?? this.sources,
            selectedItems: patch.selectedItems === undefined ? this.selectedItems : patch.selectedItems,
            referencedAliases: patch.referencedAliases ?? this.referencedAliases,
        });
    }

    /** Every clause but ordering and limits applies to a select; a set operation is combined sides. */
    private requireSelectNode(clause: string): SelectStatementNode
    {
        if (this.node.kind !== "select")
        {
            throw new QueryBuildError(
                `${clause} applies to a select — a set operation takes only ordering, limit and offset; apply it to a side before combining`
            );
        }

        return this.node;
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
        const additions = SelectQueryBuilder.resolveSelectables(items);
        const merged = [...existing, ...additions];

        SelectQueryBuilder.requireDistinctKeys(merged);

        return this.deriveBuilder<Next>({
            node: { ...select, projection: merged.map((item) => SelectQueryBuilder.projectionItemOf(item)) },
            selectedItems: merged,
            referencedAliases: Expression.mergeAliases(
                this.referencedAliases,
                ...additions.map((item) => item.expression.referencedAliases)
            ),
        });
    }

    private orderWith<Next extends QueryState>(orders: readonly OrderExpression<string>[], replace: boolean): SelectQueryBuilder<Next>
    {
        const orderNodes = orders.map((order) => order.node);

        return this.deriveBuilder<Next>({
            node: { ...this.node, orderBy: replace ? orderNodes : [...this.node.orderBy, ...orderNodes] },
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
        return this.deriveBuilder<Next>({
            node: { kind: "set_operation", with: null, operator, left: this.node, right: other.node, orderBy: [], limit: null, offset: null },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, other.freeAliases),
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

    private projectedAs(items: readonly SelectedItem[]): SelectStatementNode
    {
        return { ...this.requireSelectNode("value()"), projection: items.map((item) => SelectQueryBuilder.projectionItemOf(item)) };
    }

    private async fetchRows(node: SelectStatementNode | SetOperationNode): Promise<readonly DatabaseRow[]>
    {
        return await this.assembled(this.dependencies.services.grammar.compile(node));
    }

    private async assembled(compiled: CompiledQuery): Promise<readonly DatabaseRow[]>
    {
        const result = await this.run(compiled, { carriesLock: this.carriesLock });

        return this.dependencies.services.assembler.assemble(result, compiled.projection);
    }

    private async existence(negated: boolean): Promise<boolean>
    {
        const compiled = this.dependencies.services.grammar.compileExists(this.node, negated);
        const result = await this.run(compiled, { carriesLock: this.carriesLock });

        return SingleValueExtractor.extract(result, compiled.statement.text) === true;
    }

    /**
     * One execution: a statement carrying a lock is refused outside a
     * transaction before any socket is touched, and routes as a write;
     * everything else reads.
     */
    private async run(compiled: CompiledQuery, options: { readonly carriesLock: boolean }): Promise<DriverQueryResult>
    {
        if (options.carriesLock)
        {
            this.requireTransactionForLock();
        }

        return await this.dependencies.target.execute(
            compiled.statement,
            options.carriesLock ? ConnectionSide.Write : ConnectionSide.Read
        );
    }

    private requireTransactionForLock(): void
    {
        if (this.node.kind !== "select" || this.node.lock === null || this.dependencies.target.isTransaction)
        {
            return;
        }

        throw new LockOutsideTransactionError(this.dependencies.target.connectionName, this.node.lock.strength);
    }

    private static conjoin(existing: ExpressionNode | null, addition: ExpressionNode): ExpressionNode
    {
        if (existing === null)
        {
            return addition;
        }

        const operandsOf = (node: ExpressionNode): readonly ExpressionNode[] =>
            node.kind === "logical" && node.operator === LogicalOperator.And ? node.operands : [node];

        return { kind: "logical", operator: LogicalOperator.And, operands: [...operandsOf(existing), ...operandsOf(addition)] };
    }

    private static resolveSelectables(items: readonly unknown[]): readonly SelectedItem[]
    {
        const resolved: SelectedItem[] = [];

        for (const item of items)
        {
            if (item instanceof AliasedExpression)
            {
                resolved.push({ key: item.$as, expression: item.expression, hidden: false });
            }
            else if (item instanceof Expression)
            {
                resolved.push({ key: SelectQueryBuilder.ownKeyOf(item), expression: item, hidden: false });
            }
            else if (SelectQueryBuilder.isColumnSource(item))
            {
                for (const column of item.$columns)
                {
                    resolved.push({ key: column.$column, expression: column, hidden: false });
                }
            }
            else
            {
                throw new QueryBuildError(
                    "select() takes column references, aliased expressions, free functions, table references and column sets"
                );
            }
        }

        return resolved;
    }

    /** The key an expression lands under on its own: a column's property, a free function's default key — anything else needs `.as()`. */
    private static ownKeyOf(expression: AnyExpression): string
    {
        if ("$column" in expression && typeof expression.$column === "string")
        {
            return expression.$column;
        }

        if (expression.$as !== null)
        {
            return expression.$as;
        }

        throw new QueryBuildError(
            "a select item needs an output key — give the expression an alias with .as(name); columns and free functions carry their own"
        );
    }

    /** `value()` / `pluck()` accept any expression: its own key when it has one, a fallback otherwise — the key never reaches the caller. */
    private static itemFor(expression: AnyExpression, fallbackKey: string): SelectedItem
    {
        const ownKey = "$column" in expression && typeof expression.$column === "string" ? expression.$column : expression.$as;

        return { key: ownKey ?? fallbackKey, expression, hidden: false };
    }

    private static isColumnSource(item: unknown): item is { readonly $columns: readonly ColumnExpression[] }
    {
        return typeof item === "object" && item !== null && "$columns" in item && Array.isArray(item.$columns);
    }

    private static requireDistinctKeys(items: readonly SelectedItem[]): void
    {
        const seenKeys = new Set<string>();

        for (const item of items)
        {
            if (seenKeys.has(item.key))
            {
                throw new QueryBuildError(`the select list lands two items on the output key '${item.key}' — alias one of them`);
            }

            seenKeys.add(item.key);
        }
    }

    private static projectionItemOf(item: SelectedItem): ProjectionItemNode
    {
        return {
            kind: "projection_item",
            expression: item.expression.node,
            outputKey: item.key,
            family: item.expression.family,
            decode: item.expression.decode,
            hidden: item.hidden,
        };
    }
}
