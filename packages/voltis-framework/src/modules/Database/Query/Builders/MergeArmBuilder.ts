import { MergeMatch } from "#voltis/modules/Database/Query/Ast/MergeMatch";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { WriteValueBinder } from "#voltis/modules/Database/Query/Builders/Internal/WriteValueBinder";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { InsertValues, UpdateValues } from "#voltis/modules/Database/Query/Builders/Types/WriteValues";
import type { MergeArmNode } from "#voltis/modules/Database/Query/Ast/WriteNode";
import type { MergeQueryBuilder } from "#voltis/modules/Database/Query/Builders/MergeQueryBuilder";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { WriteTarget } from "#voltis/modules/Database/Query/Builders/Types/WriteScope";

/**
 * One `when …` arm under construction: the match and its optional
 * condition are fixed, the action completes it and hands the merge
 * back. The runtime carries every action; the lenses in
 * `Types/MergeArms.ts` name the legal ones per match at compile time,
 * and the runtime refuses the rest for JavaScript callers, as Postgres
 * would.
 */
export class MergeArmBuilder<Target extends WriteTarget, Source extends SourceLike>
{
    public constructor(
        private readonly merge: MergeQueryBuilder<Target, Source>,
        private readonly target: Target,
        private readonly match: MergeMatch,
        private readonly condition: Expression<boolean | null, string, boolean> | null
    )
    {
    }

    /** Typed by `$update`; values may reference the target and the source. */
    public thenUpdate(values: UpdateValues<Target["$definitions"], Target["$alias"] | Source["$alias"]>): MergeQueryBuilder<Target, Source>
    {
        this.requireMatchAdmits("thenUpdate()", [MergeMatch.Matched, MergeMatch.NotMatchedBySource]);

        const bound = WriteValueBinder.assignments(this.target, values, "thenUpdate()");

        return this.complete({ kind: "update", assignments: bound.assignments }, bound.referencedAliases);
    }

    /** Typed by `$insert`; values may reference the source. An empty object is `insert default values`. */
    public thenInsert(values: InsertValues<Target["$definitions"], Source["$alias"]>): MergeQueryBuilder<Target, Source>
    {
        this.requireMatchAdmits("thenInsert()", [MergeMatch.NotMatched]);

        const bound = WriteValueBinder.insertAction(this.target, values, "thenInsert()");

        return this.complete({ kind: "insert", columns: bound.columnNames, values: bound.values }, bound.referencedAliases);
    }

    public thenDelete(): MergeQueryBuilder<Target, Source>
    {
        this.requireMatchAdmits("thenDelete()", [MergeMatch.Matched, MergeMatch.NotMatchedBySource]);

        return this.complete({ kind: "delete" }, []);
    }

    public thenDoNothing(): MergeQueryBuilder<Target, Source>
    {
        return this.complete({ kind: "do_nothing" }, []);
    }

    private complete(action: MergeArmNode["action"], referencedAliases: readonly string[]): MergeQueryBuilder<Target, Source>
    {
        return this.merge.withArm(
            { kind: "merge_arm", match: this.match, condition: this.condition === null ? null : this.condition.node, action },
            this.condition === null ? referencedAliases : [...referencedAliases, ...this.condition.referencedAliases]
        );
    }

    private requireMatchAdmits(verb: string, admitted: readonly MergeMatch[]): void
    {
        if (admitted.includes(this.match) === false)
        {
            throw new QueryBuildError(`${verb} is not an action of a 'when ${this.match}' arm`);
        }
    }
}
