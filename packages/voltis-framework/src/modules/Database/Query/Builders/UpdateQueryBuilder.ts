import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { SoftDeleteAssembler } from "@voltis/modules/Database/Query/Builders/Internal/SoftDeleteAssembler";
import { SoftDeleteMode } from "@voltis/modules/Database/Query/Builders/Types/SoftDeleteMode";
import { SoftDeleteScope } from "@voltis/modules/Database/Query/Builders/Internal/SoftDeleteScope";
import type { SoftDeleteTable } from "@voltis/modules/Database/Query/Builders/Types/SoftDeleteTable";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import { UnrestrictedWriteError } from "@voltis/modules/Database/Errors/UnrestrictedWriteError";
import { WriteValueBinder } from "@voltis/modules/Database/Query/Builders/Internal/WriteValueBinder";
import type { AssignmentNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DuplicateKeyGuard } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
import type { NumericColumnOfTarget, ReturningFamiliesOf, ReturningRowOf, ScopeOf, SourceEntryOf, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { QuerySource, SourceFamilies } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { Selectable } from "@voltis/modules/Database/Query/Expressions/Types/Selectable";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { StatementNode, UpdateStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { UpdateValues } from "@voltis/modules/Database/Query/Builders/Types/WriteValues";
import type { WithNode } from "@voltis/modules/Database/Query/Ast/SourceNode";

type UpdateShape = {
    readonly node: UpdateStatementNode;
    readonly referencedAliases: readonly string[];
    readonly isUnrestrictedAllowed: boolean;
    readonly softDeleteScope: SoftDeleteScope;
};

/**
 * `update(table)`: `set` with values or expressions, `increment` /
 * `decrement` as sugar over `column.plus(n)`, `from(source)` for the
 * join update, AND-chained `where`, and `returning()` or `execute()`.
 * No `where` and no `allowUnrestricted()` is `UnrestrictedWriteError`
 * at execution, before any socket — a guard against forgetting, not
 * against intent. Immutable and write-natured like every builder.
 */
export class UpdateQueryBuilder<Target extends WriteTarget, Sources extends readonly QuerySource[]> extends StatementBuilder
{
    /** The statement as this builder was given it — what every clause method derives from. */
    private readonly rawNode: UpdateStatementNode;

    private readonly target: Target;
    private readonly referencedAliases: readonly string[];
    private readonly isUnrestrictedAllowed: boolean;
    private readonly softDeleteScope: SoftDeleteScope;
    private assembledNode: UpdateStatementNode | null = null;

    public constructor(dependencies: QueryBuilderDependencies, target: Target, shape: UpdateShape)
    {
        super(dependencies);
        this.target = target;
        this.rawNode = shape.node;
        this.referencedAliases = shape.referencedAliases;
        this.isUnrestrictedAllowed = shape.isUnrestrictedAllowed;
        this.softDeleteScope = shape.softDeleteScope;
    }

    /**
     * The statement as it runs: the clauses this builder was given, plus
     * the read filter of every soft-delete table in its `from()`
     * sources. The target itself is never filtered.
     */
    public get node(): UpdateStatementNode
    {
        this.assembledNode ??= SoftDeleteAssembler.assembleUpdate(this.rawNode, this.softDeleteScope);

        return this.assembledNode;
    }

    public static over<Target extends WriteTarget>(
        dependencies: QueryBuilderDependencies,
        target: Target,
        withNode: WithNode | null
    ): UpdateQueryBuilder<Target, readonly [SourceEntryOf<Target>]>
    {
        return new UpdateQueryBuilder(dependencies, target, {
            node: { kind: "update", with: withNode, target: target.$toSourceNode(), assignments: [], from: [], where: null, returning: null },
            referencedAliases: [],
            isUnrestrictedAllowed: false,
            softDeleteScope: SoftDeleteScope.LIVE,
        });
    }

    /** Typed by `$update`; values may be expressions over the target and any `from` source. */
    public set(values: UpdateValues<Target["$definitions"], ScopeOf<Sources>>): UpdateQueryBuilder<Target, Sources>
    {
        const bound = WriteValueBinder.assignments(this.target, values, "set()");

        return this.withAssignments(bound.assignments, bound.referencedAliases);
    }

    /** `set column = column + amount` — combine with `returning(column)` for the new value in one round trip. */
    public increment(column: NumericColumnOfTarget<Target>, amount: number = 1): UpdateQueryBuilder<Target, Sources>
    {
        return this.adjust(column, amount, "increment()");
    }

    public decrement(column: NumericColumnOfTarget<Target>, amount: number = 1): UpdateQueryBuilder<Target, Sources>
    {
        return this.adjust(column, -amount, "decrement()");
    }

    /** Postgres's `update … from`: the join update; `where` may then reference the source. */
    public from<Source extends SourceLike>(source: Source): UpdateQueryBuilder<Target, readonly [...Sources, SourceEntryOf<Source>]>
    {
        return new UpdateQueryBuilder<Target, readonly [...Sources, SourceEntryOf<Source>]>(this.dependencies, this.target, {
            node: { ...this.rawNode, from: [...this.rawNode.from, source.$toSourceNode()] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, source.$freeAliases),
            isUnrestrictedAllowed: this.isUnrestrictedAllowed,
            softDeleteScope: this.softDeleteScope,
        });
    }

    /** AND-chained; an expression referencing a table outside the update's scope is refused at the call. */
    public where<Refs extends ScopeOf<Sources>>(condition: Expression<boolean | null, Refs, boolean>): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({
            node: { ...this.rawNode, where: StatementBuilder.conjoin(this.rawNode.where, condition.node) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
            isUnrestrictedAllowed: this.isUnrestrictedAllowed,
            softDeleteScope: this.softDeleteScope,
        });
    }

    /** States in code that touching every row is meant. */
    public allowUnrestricted(): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({
            node: this.rawNode,
            referencedAliases: this.referencedAliases,
            isUnrestrictedAllowed: true,
            softDeleteScope: this.softDeleteScope,
        });
    }

    /**
     * Reads the retired rows of soft-delete tables in `from()` too:
     * every one, or only the tables named. The target is never filtered
     * either way, but a retired source row can now match, so the update
     * may touch more target rows.
     */
    public withTrashed(...tables: readonly SoftDeleteTable[]): UpdateQueryBuilder<Target, Sources>
    {
        return this.withSoftDeleteMode("withTrashed()", SoftDeleteMode.WithTrashed, tables);
    }

    /** Reads only the retired rows of soft-delete tables in `from()`: every one, or only the tables named. */
    public onlyTrashed(...tables: readonly SoftDeleteTable[]): UpdateQueryBuilder<Target, Sources>
    {
        return this.withSoftDeleteMode("onlyTrashed()", SoftDeleteMode.OnlyTrashed, tables);
    }

    // ------------------------------------------------------------------
    // Conditional clauses and reuse
    // ------------------------------------------------------------------

    /** Applies the callback when `condition` holds — a boolean, never a truthiness test: `when(0, …)` and `when("", …)` are refused. */
    public when(condition: boolean, callback: (query: UpdateQueryBuilder<Target, Sources>) => UpdateQueryBuilder<Target, Sources>): UpdateQueryBuilder<Target, Sources>
    {
        return QueryOptionValidator.requireBoolean(condition, "when()") ? callback(this) : this;
    }

    /** The mirror of `when()`: applies the callback when `condition` does NOT hold. */
    public unless(condition: boolean, callback: (query: UpdateQueryBuilder<Target, Sources>) => UpdateQueryBuilder<Target, Sources>): UpdateQueryBuilder<Target, Sources>
    {
        return QueryOptionValidator.requireBoolean(condition, "unless()") ? this : callback(this);
    }

    /** Runs the callback with the narrowed value when it is neither `null` nor `undefined` — an optional parameter's natural shape. */
    public whenPresent<Value>(
        value: Value | null | undefined,
        callback: (query: UpdateQueryBuilder<Target, Sources>, value: NonNullable<Value>) => UpdateQueryBuilder<Target, Sources>
    ): UpdateQueryBuilder<Target, Sources>
    {
        return value === null || value === undefined ? this : callback(this, value);
    }

    /** The mirror of `whenPresent()`: runs the callback when the value IS `null` or `undefined`. */
    public whenAbsent(value: unknown, callback: (query: UpdateQueryBuilder<Target, Sources>) => UpdateQueryBuilder<Target, Sources>): UpdateQueryBuilder<Target, Sources>
    {
        return value === null || value === undefined ? callback(this) : this;
    }

    /** Applies a plain function to the builder — the reuse primitive; a from() inside it widens the scope the result carries. */
    public pipe<NextSources extends readonly QuerySource[]>(
        transform: (query: UpdateQueryBuilder<Target, Sources>) => UpdateQueryBuilder<Target, NextSources>
    ): UpdateQueryBuilder<Target, NextSources>
    {
        return transform(this);
    }

    /** Calls a side-effect function with the builder and returns the builder unchanged. */
    public tap(sideEffect: (query: UpdateQueryBuilder<Target, Sources>) => void): UpdateQueryBuilder<Target, Sources>
    {
        sideEffect(this);

        return this;
    }

    public returning(): ReturningQuery<Target["$row"], Target["$families"]>;
    public returning<Items extends readonly Selectable<ScopeOf<Sources>>[]>(
        this: DuplicateKeyGuard<Items, UpdateQueryBuilder<Target, Sources>>,
        ...items: Items
    ): ReturningQuery<ReturningRowOf<Sources, Items>, ReturningFamiliesOf<Sources, Items>>;
    public returning<Row extends object, Families extends SourceFamilies>(...items: readonly unknown[]): ReturningQuery<Row, Families>
    {
        return ReturningQuery.over<Row, Families>(this.dependencies, this.node, this.target, items, () => this.assertSafeToExecute());
    }

    /** Runs the update; the affected row count. */
    public async execute(): Promise<number>
    {
        this.assertSafeToExecute();

        const compiled = this.compile();
        const result = await this.dependencies.target.execute(compiled.statement, this.nature);

        return result.affectedCount ?? 0;
    }

    protected override compile(): CompiledQuery
    {
        return this.dependencies.services.grammar.compile(this.node);
    }

    protected override statementNode(): StatementNode
    {
        return this.node;
    }

    protected override assertSafeToExecute(): void
    {
        // The caller's own where decides: a soft-delete filter on a joined
        // source never makes an unrestricted write look restricted.
        if (this.rawNode.where === null && this.isUnrestrictedAllowed === false)
        {
            throw new UnrestrictedWriteError("update", this.target.$name);
        }
    }

    private adjust(column: NumericColumnOfTarget<Target>, amount: number, verb: string): UpdateQueryBuilder<Target, Sources>
    {
        if (column.$table !== this.target.$alias)
        {
            throw new QueryBuildError(`${verb} takes a column of '${this.target.$alias}' — received a column of '${column.$table}'`);
        }

        if (Number.isFinite(amount) === false)
        {
            throw new QueryBuildError(`${verb} takes a finite amount — received ${String(amount)}`);
        }

        const reference = this.target.$column(column.$column);

        WriteValueBinder.requireWritable(this.target, column.$column, verb);

        if ((reference instanceof NumericExpression) === false)
        {
            throw new QueryBuildError(`${verb} takes a numeric column — '${column.$column}' is not one`);
        }

        return this.withAssignments(
            [{ kind: "assignment", column: WriteValueBinder.columnNameOf(this.target, column.$column), value: reference.plus(amount).node }],
            reference.referencedAliases
        );
    }

    private withAssignments(additions: readonly AssignmentNode[], referencedAliases: readonly string[]): UpdateQueryBuilder<Target, Sources>
    {
        const assignedColumns = new Set(this.rawNode.assignments.map((assignment) => assignment.column));

        for (const addition of additions)
        {
            if (assignedColumns.has(addition.column))
            {
                throw new QueryBuildError(`the update already sets '${addition.column}'`);
            }
        }

        return this.derive({
            node: { ...this.rawNode, assignments: [...this.rawNode.assignments, ...additions] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, referencedAliases),
            isUnrestrictedAllowed: this.isUnrestrictedAllowed,
            softDeleteScope: this.softDeleteScope,
        });
    }

    private withSoftDeleteMode(verb: string, mode: SoftDeleteMode, tables: readonly SoftDeleteTable[]): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({
            node: this.rawNode,
            referencedAliases: this.referencedAliases,
            isUnrestrictedAllowed: this.isUnrestrictedAllowed,
            softDeleteScope: this.softDeleteScope.withMode(verb, mode, tables),
        });
    }

    private derive(shape: UpdateShape): UpdateQueryBuilder<Target, Sources>
    {
        return new UpdateQueryBuilder<Target, Sources>(this.dependencies, this.target, shape);
    }
}
