import { ManagedColumnAssembler } from "#voltis/modules/Database/Query/Builders/Internal/ManagedColumnAssembler";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { SoftDeleteScope } from "#voltis/modules/Database/Query/Builders/Internal/SoftDeleteScope";
import { MergeQueryBuilder } from "#voltis/modules/Database/Query/Builders/MergeQueryBuilder";
import type { QueryBuilderDependencies } from "#voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { WithNode } from "#voltis/modules/Database/Query/Ast/SourceNode";
import type { WriteTarget } from "#voltis/modules/Database/Query/Builders/Types/WriteScope";

/**
 * What `merge(target)` returns: a merge needs its source and the join
 * condition before any arm makes sense, so `using(source, on)` is the
 * only step — the source may be a table, an aliased table, a named
 * query or a typed `VALUES` source, and `on` may reference both.
 */
export class MergeUsingStep<Target extends WriteTarget>
{
    public constructor(
        private readonly dependencies: QueryBuilderDependencies,
        private readonly target: Target,
        private readonly withNode: WithNode | null
    )
    {
    }

    public using<Source extends SourceLike, Refs extends Target["$alias"] | Source["$alias"]>(
        source: Source,
        on: Expression<boolean | null, Refs, boolean>
    ): MergeQueryBuilder<Target, Source>
    {
        return new MergeQueryBuilder<Target, Source>(this.dependencies, this.target, {
            node: {
                kind: "merge",
                with: this.withNode,
                target: this.target.$toSourceNode(),
                source: source.$toSourceNode(),
                on: on.node,
                arms: [],
                returning: null,
            },
            referencedAliases: Expression.mergeAliases(source.$freeAliases, on.referencedAliases),
            softDeleteScope: SoftDeleteScope.LIVE,
            managedWriteMode: ManagedColumnAssembler.DEFAULT_MODE,
        });
    }
}
