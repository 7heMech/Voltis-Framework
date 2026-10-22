import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ManagedColumnAssembler } from "@voltis/modules/Database/Query/Builders/Internal/ManagedColumnAssembler";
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
import type { ManagedWriteMode } from "@voltis/modules/Database/Query/Builders/Types/ManagedWriteMode";
import type { NoTimestampsTable } from "@voltis/modules/Database/Schema/Types/NoTimestampsTable";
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
    readonly managedWriteMode: ManagedWriteMode;

    /** Whether `set()` gave the update a value — what stamps its update time; an increment alone does not. */
    readonly setsValues: boolean;
};

/**
 * `update(table)`: `set` with values or expressions, `increment` /
 * `decrement` as sugar over `column.plus(n)`, `from(source)` for the
 * join update, AND-chained `where`, and `returning()` or `execute()`.
 * No `where` and no `allowUnrestricted()` is `UnrestrictedWriteError`
 * at execution, before any socket — a guard against forgetting, not
 * against intent. Immutable and write-natured like every builder.
 *
 * On a table with the `timestamps` option the update stamps its update
 * time when it sets a value — one made only of increments and
 * decrements only under `withTimestamps()` — and on one with the
 * `versionColumn` option it moves the version on, unless it says
 * `withoutVersioning()`; a column the update sets itself keeps its value.
 */
export class UpdateQueryBuilder<Target extends WriteTarget, Sources extends readonly QuerySource[]> extends StatementBuilder
{
    /** The statement as this builder was given it — what every clause method derives from. */
    private readonly rawNode: UpdateStatementNode;

    private readonly target: Target;
    private readonly referencedAliases: readonly string[];
    private readonly isUnrestrictedAllowed: boolean;
    private readonly softDeleteScope: SoftDeleteScope;
    private readonly managedWriteMode: ManagedWriteMode;
    private readonly setsValues: boolean;
    private assembledNode: UpdateStatementNode | null = null;

    public constructor(dependencies: QueryBuilderDependencies, target: Target, shape: UpdateShape)
    {
        super(dependencies);
        this.target = target;
        this.rawNode = shape.node;
        this.referencedAliases = shape.referencedAliases;
        this.isUnrestrictedAllowed = shape.isUnrestrictedAllowed;
        this.softDeleteScope = shape.softDeleteScope;
        this.managedWriteMode = shape.managedWriteMode;
        this.setsValues = shape.setsValues;
    }

    /**
     * The statement as it runs: the clauses this builder was given, plus
     * the read filter of every soft-delete table in its `from()`
     * sources — the target itself is never filtered — and the columns
     * its table declares writes manage.
     */
    public get node(): UpdateStatementNode
    {
        this.assembledNode ??= ManagedColumnAssembler.assembleUpdate(
            SoftDeleteAssembler.assembleUpdate(this.rawNode, this.softDeleteScope),
            this.target,
            this.managedWriteMode,
            this.setsValues
        );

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
            managedWriteMode: ManagedColumnAssembler.DEFAULT_MODE,
            setsValues: false,
        });
    }

    /** Typed by `$update`; values may be expressions over the target and any `from` source. */
    public set(values: UpdateValues<Target["$definitions"], ScopeOf<Sources>>): UpdateQueryBuilder<Target, Sources>
    {
        const bound = WriteValueBinder.assignments(this.target, values, "set()");

        return this.withAssignments(bound.assignments, bound.referencedAliases, true);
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
            ...this.currentShape,
            node: { ...this.rawNode, from: [...this.rawNode.from, source.$toSourceNode()] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, source.$freeAliases),
        });
    }

    /** AND-chained; an expression referencing a table outside the update's scope is refused at the call. */
    public where<Refs extends ScopeOf<Sources>>(condition: Expression<boolean | null, Refs, boolean>): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({
            ...this.currentShape,
            node: { ...this.rawNode, where: StatementBuilder.conjoin(this.rawNode.where, condition.node) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
        });
    }

    /** States in code that touching every row is meant. */
    public allowUnrestricted(): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({ ...this.currentShape, isUnrestrictedAllowed: true });
    }

    /**
     * Stamps the update time even when the update's only assignments are
     * increments and decrements, which leave it alone by themselves: a
     * balance moved by `increment()` that is the row's own change, say.
     * A compile error on a table declared without the `timestamps`
     * option, and refused with `QueryBuildError` should one reach it.
     */
    public withTimestamps(this: Target extends NoTimestampsTable ? never : this): UpdateQueryBuilder<Target, Sources>
    {
        // The `this` type refuses a table without the option; a table whose
        // type lost the mark is refused here instead.
        const builder = this as unknown as UpdateQueryBuilder<Target, Sources>;

        if (builder.target.$definition.timestampColumns === null)
        {
            throw new QueryBuildError(
                `withTimestamps() stamps the update time of a table with the timestamps option, and '${builder.target.$name}' ` +
                `declares none`
            );
        }

        return builder.derive({ ...builder.currentShape, managedWriteMode: { ...builder.managedWriteMode, timestamps: "always" } });
    }

    /**
     * Leaves the table's timestamps as they are, for this update: nothing
     * is stamped but what `set()` writes itself. Nothing changes on a
     * table without the `timestamps` option.
     */
    public withoutTimestamps(): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({ ...this.currentShape, managedWriteMode: { ...this.managedWriteMode, timestamps: "never" } });
    }

    /**
     * Leaves the version as it is, for this update — a counter moved on
     * every page view, say, which should not make every save of the row
     * by someone who loaded it before conflict. The update is then
     * invisible to optimistic locking: a save that loaded the row before
     * it passes its check, and overwrites the update if it changes the
     * same column. Nothing changes on a table without the
     * `versionColumn` option.
     */
    public withoutVersioning(): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({ ...this.currentShape, managedWriteMode: { ...this.managedWriteMode, versioning: "skip" } });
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

    /**
     * Reads only the retired rows of soft-delete tables in `from()`:
     * every one, or only the tables named. The target is never filtered,
     * so with no table named, `from()` must read a table with the
     * `softDeletes` option by the time the statement is built, or it is
     * refused; match the target's retired rows in `where()`.
     */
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
        return this.dependencies.services.grammar.compile(this.node, this.compileOptions());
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
            reference.referencedAliases,
            false
        );
    }

    private withAssignments(
        additions: readonly AssignmentNode[],
        referencedAliases: readonly string[],
        setsValues: boolean
    ): UpdateQueryBuilder<Target, Sources>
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
            ...this.currentShape,
            node: { ...this.rawNode, assignments: [...this.rawNode.assignments, ...additions] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, referencedAliases),
            setsValues: this.setsValues || setsValues,
        });
    }

    private withSoftDeleteMode(verb: string, mode: SoftDeleteMode, tables: readonly SoftDeleteTable[]): UpdateQueryBuilder<Target, Sources>
    {
        return this.derive({ ...this.currentShape, softDeleteScope: this.softDeleteScope.withMode(verb, mode, tables) });
    }

    /** Everything this builder was given, for a derivation to change one part of. */
    private get currentShape(): UpdateShape
    {
        return {
            node: this.rawNode,
            referencedAliases: this.referencedAliases,
            isUnrestrictedAllowed: this.isUnrestrictedAllowed,
            softDeleteScope: this.softDeleteScope,
            managedWriteMode: this.managedWriteMode,
            setsValues: this.setsValues,
        };
    }

    private derive(shape: UpdateShape): UpdateQueryBuilder<Target, Sources>
    {
        return new UpdateQueryBuilder<Target, Sources>(this.dependencies, this.target, shape);
    }
}
