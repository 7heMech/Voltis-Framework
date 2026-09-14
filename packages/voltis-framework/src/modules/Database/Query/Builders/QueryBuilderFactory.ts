import { DeleteQueryBuilder } from "@voltis/modules/Database/Query/Builders/DeleteQueryBuilder";
import { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";
import { MergeUsingStep } from "@voltis/modules/Database/Query/Builders/MergeUsingStep";
import { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import { TruncateStatement } from "@voltis/modules/Database/Query/Builders/TruncateStatement";
import { UpdateQueryBuilder } from "@voltis/modules/Database/Query/Builders/UpdateQueryBuilder";
import { WithClauseBuilder } from "@voltis/modules/Database/Query/Builders/WithClauseBuilder";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { NamedQueryLike } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SourceEntryOf, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { TruncateOptions } from "@voltis/modules/Database/Query/Builders/Types/TruncateOptions";

/**
 * Constructs builders over one target: the connection and the
 * transaction handle each hold one as a private field and delegate
 * their builder verbs to it, so the verbs are the only members that
 * land on their prototypes. The read entry is `from()`; `with()` heads
 * a statement with CTEs; `insert` / `update` / `delete` / `merge` /
 * `truncate` are the write entries, each write-natured.
 */
export class QueryBuilderFactory
{
    public constructor(private readonly dependencies: QueryBuilderDependencies) {}

    public from<Source extends SourceLike>(source: Source): SelectQueryBuilder<FromState<Source>>
    {
        return SelectQueryBuilder.from(this.dependencies, source, null);
    }

    public with<Members extends readonly NamedQueryLike[]>(...named: Members): WithClauseBuilder<Members[number]["$free"]>
    {
        return new WithClauseBuilder(this.dependencies, named);
    }

    public insert<Target extends WriteTarget>(target: Target): InsertQueryBuilder<Target>
    {
        return InsertQueryBuilder.into(this.dependencies, target, null);
    }

    public update<Target extends WriteTarget>(target: Target): UpdateQueryBuilder<Target, readonly [SourceEntryOf<Target>]>
    {
        return UpdateQueryBuilder.over(this.dependencies, target, null);
    }

    public delete<Target extends WriteTarget>(target: Target): DeleteQueryBuilder<Target, readonly [SourceEntryOf<Target>]>
    {
        return DeleteQueryBuilder.over(this.dependencies, target, null);
    }

    public merge<Target extends WriteTarget>(target: Target): MergeUsingStep<Target>
    {
        return new MergeUsingStep(this.dependencies, target, null);
    }

    public truncate(target: WriteTarget, options: TruncateOptions = {}): TruncateStatement
    {
        return new TruncateStatement(this.dependencies, target, options);
    }
}
