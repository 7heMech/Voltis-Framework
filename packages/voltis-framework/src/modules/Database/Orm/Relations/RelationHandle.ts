import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { RelationNode } from "@voltis/modules/Database/Orm/Relations/RelationNode";
import type { RelationSet } from "@voltis/modules/Database/Orm/Relations/RelationSet";
import type { HandleStep } from "@voltis/modules/Database/Orm/Types/HandleStep";
import type { AnyLoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";
import type { NarrowedSteps } from "@voltis/modules/Database/Orm/Types/NarrowedSteps";
import type { AnyRelation } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationHandleType } from "@voltis/modules/Database/Orm/Types/RelationHandleType";
import type { RelationTargetOf } from "@voltis/modules/Database/Orm/Types/RelationParts";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * One relation of a repository's `relations`, as the value `with()` and
 * `load()` take: its path from the repository's table — `comments`, or
 * `comments.author` for one nested under another — with the relations
 * nested under it as properties of their own. `where()` gives the same
 * relation, narrowed to the rows that match.
 */
export class RelationHandle<RootAlias extends string, Steps extends readonly AnyLoadStep[], Declaration extends AnyRelation>
{
    public static readonly displayName: string = "RelationHandle";

    // Type-only: no value at runtime, read by the compiler alone. It is
    // what loading the handle adds to a row, step by step, and the alias
    // of the table the path starts from, which keeps one repository's
    // handles out of another's `with()`.
    declare public readonly $loads: { readonly root: RootAlias; readonly steps: Steps };

    /** The relations this handle comes from. */
    public readonly $set: RelationSet;

    /** The steps from the repository's table down to this handle's parent. */
    public readonly $parentSteps: readonly HandleStep[];

    /** This handle's own relation, with its narrowing. */
    public readonly $step: HandleStep;

    private constructor(set: RelationSet, parentSteps: readonly HandleStep[], step: HandleStep)
    {
        this.$set = set;
        this.$parentSteps = parentSteps;
        this.$step = step;

        for (const childNode of step.node.children)
        {
            Object.defineProperty(this, childNode.name, {
                value: new RelationHandle(set, [...parentSteps, step], { node: childNode, narrowing: null }),
                enumerable: true,
                writable: false,
                configurable: false,
            });
        }
    }

    /** The handle for one of a set's own relations. */
    public static forRelation(set: RelationSet, node: RelationNode): RelationHandle<string, readonly AnyLoadStep[], AnyRelation>
    {
        return new RelationHandle(set, [], { node: node, narrowing: null });
    }

    /**
     * The same relation, limited to the related rows that match
     * `condition`: a condition over the related table, combined with
     * any earlier `where()` by AND. A relation that holds one row may
     * then hold none. The relations nested under it load under the rows
     * that match.
     */
    public where(
        condition: Expression<boolean | null, RelationTargetOf<Declaration>["$alias"], boolean>
    ): RelationHandleType<RootAlias, NarrowedSteps<Steps>, Declaration>
    {
        const node = this.$step.node;
        const targetAlias = node.relation.target.$alias;

        if (condition instanceof Expression === false)
        {
            throw new QueryBuildError(
                `where() on the relation '${node.path}' takes a condition over its related table ` +
                `'${PersistedSubject.tableNameOf(node.relation.target.$definition)}'`
            );
        }

        const otherAliases = condition.referencedAliases.filter((alias) => alias !== targetAlias);

        if (otherAliases.length > 0)
        {
            throw new QueryBuildError(
                `where() on the relation '${node.path}' takes a condition over its related table, aliased ` +
                `'${targetAlias}', and this one also references ${otherAliases.map((alias) => `'${alias}'`).join(", ")}`
            );
        }

        const narrowing = { conditions: [...(this.$step.narrowing?.conditions ?? []), condition] };

        // The same relation with one more condition: the type adds the
        // narrowing, and the nested handles the constructor builds are
        // the ones the type names.
        return new RelationHandle(this.$set, this.$parentSteps, { node: node, narrowing: narrowing }) as unknown as RelationHandleType<
            RootAlias,
            NarrowedSteps<Steps>,
            Declaration
        >;
    }
}
