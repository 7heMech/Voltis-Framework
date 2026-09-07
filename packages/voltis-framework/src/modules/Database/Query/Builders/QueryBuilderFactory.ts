import { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import { WithClauseBuilder } from "@voltis/modules/Database/Query/Builders/WithClauseBuilder";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { NamedQueryLike } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * Constructs builders over one target: the connection and the
 * transaction handle each hold one as a private field and delegate
 * their builder verbs to it, so the verbs are the only members that
 * land on their prototypes. The read entry is `from()`; `with()` heads
 * a statement with CTEs; the write verbs land with the write builders.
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
}
