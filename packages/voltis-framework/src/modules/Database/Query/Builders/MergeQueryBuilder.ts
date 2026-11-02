import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ManagedColumnAssembler } from "@voltis/modules/Database/Query/Builders/Internal/ManagedColumnAssembler";
import { SoftDeleteAssembler } from "@voltis/modules/Database/Query/Builders/Internal/SoftDeleteAssembler";
import { SoftDeleteMode } from "@voltis/modules/Database/Query/Builders/Types/SoftDeleteMode";
import type { SoftDeleteScope } from "@voltis/modules/Database/Query/Builders/Internal/SoftDeleteScope";
import type { SoftDeleteTable } from "@voltis/modules/Database/Query/Builders/Types/SoftDeleteTable";
import { MergeArmBuilder } from "@voltis/modules/Database/Query/Builders/MergeArmBuilder";
import { MergeMatch } from "@voltis/modules/Database/Query/Ast/MergeMatch";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DuplicateKeyGuard } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
import type { ManagedWriteMode } from "@voltis/modules/Database/Query/Builders/Types/ManagedWriteMode";
import type { MatchedArm, NotMatchedArm, NotMatchedBySourceArm } from "@voltis/modules/Database/Query/Builders/Types/MergeArms";
import type { MergeArmNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { MergeReturnable, ReturningFamiliesOf, ReturningRowOf, SourceEntryOf, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { MergeStatementNode, StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SourceFamilies } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";

type MergeShape = {
    readonly node: MergeStatementNode;
    readonly referencedAliases: readonly string[];
    readonly softDeleteScope: SoftDeleteScope;
    readonly managedWriteMode: ManagedWriteMode;
};

/** The sources a merge's expressions and `returning` see: the target and the source, both present for every row an arm touches. */
export type MergeSources<Target extends WriteTarget, Source extends SourceLike> = readonly [SourceEntryOf<Target>, SourceEntryOf<Source>];

/**
 * `merge(target).using(source, on)`: the reconciliation statement —
 * `whenMatched` / `whenNotMatched` / `whenNotMatchedBySource` arms, each
 * with an optional condition, repeatable and applied in order, then
 * `returning(mergeAction(), …)` or `execute()`. `MERGE` can raise a
 * unique violation under concurrent inserts, which is why it never
 * backs an upsert: `insert(...).onConflict(...)` is that statement.
 *
 * A soft-delete table is refused as the source unless the merge says
 * `withTrashed()`: the only place a filter could go is the MERGE's ON,
 * where a retired source row would count as NOT MATCHED and fire the
 * insert arms. Merge from a filtered named query instead. The
 * refusal fires when the statement is built — at `execute()`,
 * `returning()`, `toSql()`, `dump()` or `explain()`.
 *
 * On a table with the `timestamps` option the update arms stamp the
 * update time and the insert arms both times, and on one with the
 * `versionColumn` option the update arms move the version on; a column
 * an arm sets itself keeps its value, and `withoutTimestamps()` /
 * `withoutVersioning()` turn either off.
 */
export class MergeQueryBuilder<Target extends WriteTarget, Source extends SourceLike> extends StatementBuilder
{
    /** The statement as this builder was given it — what every arm derives from. */
    private readonly rawNode: MergeStatementNode;

    private readonly target: Target;
    private readonly referencedAliases: readonly string[];
    private readonly softDeleteScope: SoftDeleteScope;
    private readonly managedWriteMode: ManagedWriteMode;
    private assembledNode: MergeStatementNode | null = null;

    public constructor(dependencies: QueryBuilderDependencies, target: Target, shape: MergeShape)
    {
        super(dependencies);
        this.target = target;
        this.rawNode = shape.node;
        this.referencedAliases = shape.referencedAliases;
        this.softDeleteScope = shape.softDeleteScope;
        this.managedWriteMode = shape.managedWriteMode;
    }

    /** The statement as it runs, after the soft-delete source refusal. */
    public get node(): MergeStatementNode
    {
        this.assembledNode ??= ManagedColumnAssembler.assembleMerge(
            SoftDeleteAssembler.assembleMerge(this.rawNode, this.softDeleteScope),
            this.target,
            this.managedWriteMode
        );

        return this.assembledNode;
    }

    public whenMatched<Refs extends Target["$alias"] | Source["$alias"] = never>(
        condition?: Expression<boolean | null, Refs, boolean>
    ): MatchedArm<Target, Source>
    {
        return this.arm(MergeMatch.Matched, condition);
    }

    public whenNotMatched<Refs extends Target["$alias"] | Source["$alias"] = never>(
        condition?: Expression<boolean | null, Refs, boolean>
    ): NotMatchedArm<Target, Source>
    {
        return this.arm(MergeMatch.NotMatched, condition);
    }

    public whenNotMatchedBySource<Refs extends Target["$alias"] | Source["$alias"] = never>(
        condition?: Expression<boolean | null, Refs, boolean>
    ): NotMatchedBySourceArm<Target, Source>
    {
        return this.arm(MergeMatch.NotMatchedBySource, condition);
    }

    /** The continuation of an arm — the arm builder's, not userland's. */
    public withArm(arm: MergeArmNode, referencedAliases: readonly string[]): MergeQueryBuilder<Target, Source>
    {
        return new MergeQueryBuilder<Target, Source>(this.dependencies, this.target, {
            node: { ...this.rawNode, arms: [...this.rawNode.arms, arm] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, referencedAliases),
            softDeleteScope: this.softDeleteScope,
            managedWriteMode: this.managedWriteMode,
        });
    }

    /**
     * Merges every row of a soft-delete source, retired ones included —
     * the only way a soft-delete table may be a merge's source. With a
     * table named, it must be the source.
     */
    public withTrashed(...tables: readonly SoftDeleteTable[]): MergeQueryBuilder<Target, Source>
    {
        return new MergeQueryBuilder<Target, Source>(this.dependencies, this.target, {
            node: this.rawNode,
            referencedAliases: this.referencedAliases,
            softDeleteScope: this.softDeleteScope.withMode("withTrashed()", SoftDeleteMode.WithTrashed, tables),
            managedWriteMode: this.managedWriteMode,
        });
    }

    /**
     * Leaves the table's timestamps as they are, for this merge: nothing
     * is stamped but what its arms write themselves. Nothing changes on a
     * table without the `timestamps` option.
     */
    public withoutTimestamps(): MergeQueryBuilder<Target, Source>
    {
        return this.withManagedWriteMode({ ...this.managedWriteMode, timestamps: "never" });
    }

    /**
     * Leaves the version as it is in this merge's update arms, which
     * would otherwise move it on. Nothing changes on a table without the
     * `versionColumn` option.
     */
    public withoutVersioning(): MergeQueryBuilder<Target, Source>
    {
        return this.withManagedWriteMode({ ...this.managedWriteMode, versioning: "skip" });
    }

    /**
     * Refused: a merge cannot keep only a source's retired rows, for the
     * reason it cannot hide them — the filter would sit in its ON and
     * turn every live source row into NOT MATCHED. Merge from a named
     * query that selects the retired rows instead.
     */
    public onlyTrashed(..._tables: readonly SoftDeleteTable[]): never
    {
        throw new QueryBuildError(
            "onlyTrashed() cannot apply to a merge — the filter would sit in the MERGE's ON and turn every live source " +
            "row into NOT MATCHED; merge from a named query that selects the retired rows (from(table).onlyTrashed().as(name))"
        );
    }

    /** The target's whole row, or the listed items — `mergeAction()` among them, the one `returning` that admits it. */
    public returning(): ReturningQuery<Target["$row"], Target["$families"]>;
    public returning<Items extends readonly MergeReturnable<Target["$alias"] | Source["$alias"]>[]>(
        this: DuplicateKeyGuard<Items, MergeQueryBuilder<Target, Source>>,
        ...items: Items
    ): ReturningQuery<ReturningRowOf<MergeSources<Target, Source>, Items>, ReturningFamiliesOf<MergeSources<Target, Source>, Items>>;
    public returning<Row extends object, Families extends SourceFamilies>(...items: readonly unknown[]): ReturningQuery<Row, Families>
    {
        return ReturningQuery.over<Row, Families>(this.dependencies, this.node, this.target, items, () => this.assertSafeToExecute());
    }

    /** Runs the merge; the affected row count. */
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
        if (this.rawNode.arms.length === 0)
        {
            throw new QueryBuildError("a merge needs at least one when arm before it can run");
        }
    }

    private arm(match: MergeMatch, condition: Expression<boolean | null, string, boolean> | undefined): MergeArmBuilder<Target, Source>
    {
        return new MergeArmBuilder<Target, Source>(this, this.target, match, condition ?? null);
    }

    private withManagedWriteMode(managedWriteMode: ManagedWriteMode): MergeQueryBuilder<Target, Source>
    {
        return new MergeQueryBuilder<Target, Source>(this.dependencies, this.target, {
            node: this.rawNode,
            referencedAliases: this.referencedAliases,
            softDeleteScope: this.softDeleteScope,
            managedWriteMode: managedWriteMode,
        });
    }
}
