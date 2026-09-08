import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { MergeArmBuilder } from "@voltis/modules/Database/Query/Builders/MergeArmBuilder";
import { MergeMatch } from "@voltis/modules/Database/Query/Ast/MergeMatch";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DuplicateKeyGuard } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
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
 */
export class MergeQueryBuilder<Target extends WriteTarget, Source extends SourceLike> extends StatementBuilder
{
    public readonly node: MergeStatementNode;

    private readonly target: Target;
    private readonly referencedAliases: readonly string[];

    public constructor(dependencies: QueryBuilderDependencies, target: Target, shape: MergeShape)
    {
        super(dependencies);
        this.target = target;
        this.node = shape.node;
        this.referencedAliases = shape.referencedAliases;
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
            node: { ...this.node, arms: [...this.node.arms, arm] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, referencedAliases),
        });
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
        return this.dependencies.services.grammar.compile(this.node);
    }

    protected override statementNode(): StatementNode
    {
        return this.node;
    }

    protected override get nature(): ConnectionSide
    {
        return ConnectionSide.Write;
    }

    protected override assertSafeToExecute(): void
    {
        if (this.node.arms.length === 0)
        {
            throw new QueryBuildError("a merge needs at least one when arm before it can run");
        }
    }

    private arm(match: MergeMatch, condition: Expression<boolean | null, string, boolean> | undefined): MergeArmBuilder<Target, Source>
    {
        return new MergeArmBuilder<Target, Source>(this, this.target, match, condition ?? null);
    }
}
