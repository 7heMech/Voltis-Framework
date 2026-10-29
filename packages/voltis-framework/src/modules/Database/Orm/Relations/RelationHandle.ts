import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { RelationFilter } from "@voltis/modules/Database/Orm/Relations/RelationFilter";
import type { RelationNode } from "@voltis/modules/Database/Orm/Relations/RelationNode";
import type { RelationSet } from "@voltis/modules/Database/Orm/Relations/RelationSet";
import type { HandleStep } from "@voltis/modules/Database/Orm/Types/HandleStep";
import type { AnyLoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";
import type { NarrowedSteps } from "@voltis/modules/Database/Orm/Types/NarrowedSteps";
import type { WithTrashedSteps } from "@voltis/modules/Database/Orm/Types/WithTrashedSteps";
import type { AnyRelation } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationHandleType } from "@voltis/modules/Database/Orm/Types/RelationHandleType";
import type { RelationTargetOf } from "@voltis/modules/Database/Orm/Types/RelationParts";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";

/**
 * One relation of a repository's `relations`, as the value `with()` and
 * `load()` take: its path from the repository's table — `comments`, or
 * `comments.author` for one nested under another — with the relations
 * nested under it as properties of their own. `where()` gives the same
 * relation, narrowed to the rows that match, and `withTrashed()` the
 * same relation with the related table's retired rows too; `exists()`
 * and `count()` turn it into a condition on the repository's rows.
 */
export class RelationHandle<RootAlias extends string, Steps extends readonly AnyLoadStep[], Declaration extends AnyRelation>
{
    public static readonly displayName: string = "RelationHandle";

    // Type-only: no value at runtime, read by the compiler alone. It is
    // what loading the handle adds to a row, step by step, and the alias
    // of the table the path starts from, which keeps the handles of a
    // repository over another table out of `with()`.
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
                value: new RelationHandle(set, [...parentSteps, step], { node: childNode, narrowing: null, includesRetiredRows: false }),
                enumerable: true,
                writable: false,
                configurable: false,
            });
        }
    }

    /** The handle for one of a set's own relations. */
    public static forRelation(set: RelationSet, node: RelationNode): RelationHandle<string, readonly AnyLoadStep[], AnyRelation>
    {
        return new RelationHandle(set, [], { node: node, narrowing: null, includesRetiredRows: false });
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
        return new RelationHandle(this.$set, this.$parentSteps, {
            node: node,
            narrowing: narrowing,
            includesRetiredRows: this.$step.includesRetiredRows,
        }) as unknown as RelationHandleType<
            RootAlias,
            NarrowedSteps<Steps>,
            Declaration
        >;
    }

    /**
     * The same relation, with the related table's retired rows too, on a
     * table with the `softDeletes` option. Every relation leaves them out
     * unless asked, in a load and in a filter alike, so a row retired
     * for a reason never reaches a response by default. A `belongsTo()`
     * whose key holds a retired row then loads that row instead of
     * `null`, so its type drops the `| null` that retirement adds. The
     * relations nested under it still leave their own retired rows out,
     * and a pivot's retired rows still link nothing. On a table without
     * the option, nothing changes.
     *
     * ```ts
     * const { author } = this.posts.relations;
     * const post = await this.posts.with(author.withTrashed()).findOrFail(id);
     * ```
     */
    public withTrashed(): RelationHandleType<RootAlias, WithTrashedSteps<Steps>, Declaration>
    {
        // The same relation, with retired rows asked for: the type drops
        // the `| null` retirement added, and the nested handles the
        // constructor builds are the ones the type names.
        return new RelationHandle(this.$set, this.$parentSteps, {
            node: this.$step.node,
            narrowing: this.$step.narrowing,
            includesRetiredRows: true,
        }) as unknown as RelationHandleType<RootAlias, WithTrashedSteps<Steps>, Declaration>;
    }

    /**
     * A condition on the repository's rows: true for a row with at least
     * one row this handle reaches, narrowings included, as the query's
     * own `whereHas()` filters. It is an expression, so it takes `and()`,
     * `or()` and `not()`:
     *
     * ```ts
     * this.users.query().where(recentPosts.exists().or(users.role.eq("admin")));
     * ```
     */
    public exists(): BooleanExpression<RootAlias, true>
    {
        // The subquery's only reference outside itself is the root table,
        // which the type names.
        return RelationFilter.exists(this, "exists()", false) as unknown as BooleanExpression<RootAlias, true>;
    }

    /**
     * How many rows this handle reaches from a repository row, narrowings
     * included, each row once: for a nested handle, the rows of its last
     * relation (`relations.comments.likes.count()` counts the likes on a
     * post's comments). It is a numeric expression, so it takes `gte()`,
     * `eq()` and the other comparisons:
     *
     * ```ts
     * this.users.query().where(relations.posts.count().gte(3));
     * ```
     */
    public count(): NumericExpression<number, RootAlias, true>
    {
        // The subquery's only reference outside itself is the root table,
        // which the type names.
        return RelationFilter.count(this, "count()") as unknown as NumericExpression<number, RootAlias, true>;
    }
}
