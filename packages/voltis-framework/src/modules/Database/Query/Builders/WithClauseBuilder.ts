import { DeleteQueryBuilder } from "@voltis/modules/Database/Query/Builders/DeleteQueryBuilder";
import { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";
import { MergeUsingStep } from "@voltis/modules/Database/Query/Builders/MergeUsingStep";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import { UpdateQueryBuilder } from "@voltis/modules/Database/Query/Builders/UpdateQueryBuilder";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { NamedQueryLike } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryLike";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SourceEntryOf, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { WithNode } from "@voltis/modules/Database/Query/Ast/SourceNode";

/**
 * What `db().with(...named)` returns: the CTE prefix, waiting for the
 * statement it heads. `with recursive` is emitted when any member was
 * declared with `recursive()` — the CTE, not the verb, knows. The read
 * arm is `from()`; the write arms are `insert` / `update` / `delete` /
 * `merge`, so `with(moved).insert(archive)` reads as the SQL it emits.
 */
export class WithClauseBuilder<MembersFree extends string>
{
    public constructor(
        private readonly dependencies: QueryBuilderDependencies,
        private readonly members: readonly NamedQueryLike[]
    )
    {
        if (members.length === 0)
        {
            throw new QueryBuildError("with() needs at least one named query");
        }

        const seenNames = new Set<string>();

        for (const member of members)
        {
            if (seenNames.has(member.$alias))
            {
                throw new QueryBuildError(`with() names '${member.$alias}' twice`);
            }

            seenNames.add(member.$alias);
        }
    }

    public with<More extends readonly NamedQueryLike[]>(...more: More): WithClauseBuilder<MembersFree | More[number]["$free"]>
    {
        return new WithClauseBuilder(this.dependencies, [...this.members, ...more]);
    }

    public from<Source extends SourceLike>(source: Source): SelectQueryBuilder<FromState<Source, MembersFree>>
    {
        return SelectQueryBuilder.from(this.dependencies, source, this.withNode());
    }

    public insert<Target extends WriteTarget>(target: Target): InsertQueryBuilder<Target>
    {
        return InsertQueryBuilder.into(this.dependencies, target, this.withNode());
    }

    public update<Target extends WriteTarget>(target: Target): UpdateQueryBuilder<Target, readonly [SourceEntryOf<Target>]>
    {
        return UpdateQueryBuilder.over(this.dependencies, target, this.withNode());
    }

    public delete<Target extends WriteTarget>(target: Target): DeleteQueryBuilder<Target, readonly [SourceEntryOf<Target>]>
    {
        return DeleteQueryBuilder.over(this.dependencies, target, this.withNode());
    }

    public merge<Target extends WriteTarget>(target: Target): MergeUsingStep<Target>
    {
        return new MergeUsingStep(this.dependencies, target, this.withNode());
    }

    private withNode(): WithNode
    {
        return {
            kind: "with",
            recursive: this.members.some((member) => member.$isRecursive),
            ctes: this.members.map((member) => member.$toCteNode()),
        };
    }
}
