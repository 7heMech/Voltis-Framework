import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";

/** The n-ary `and` / `or` behind the combinators: one condition passes through, several flatten into one `logical` node. */
export class LogicalCombination
{
    public static combine<Refs extends string>(
        operator: LogicalOperator,
        conditions: readonly BooleanExpression<Refs, boolean>[],
        helperName: string
    ): BooleanExpression<Refs>
    {
        const [first] = conditions;

        if (first === undefined)
        {
            throw new QueryBuildError(`${helperName}() needs at least one condition`);
        }

        if (conditions.length === 1)
        {
            return new BooleanExpression(first.node, first.referencedAliases);
        }

        return new BooleanExpression(
            { kind: "logical", operator, operands: conditions.flatMap((condition) => condition.operandsFor(operator)) },
            Expression.mergeAliases(...conditions.map((condition) => condition.referencedAliases))
        );
    }
}
