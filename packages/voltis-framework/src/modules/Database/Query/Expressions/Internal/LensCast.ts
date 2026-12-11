import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";

/**
 * The ONE narrowing site for the conditional-type lenses (`AggregateOf`,
 * `WindowOf`, `OperatorsForFamily`): the runtime class carries the whole
 * family surface, and the lens names the subset the argument's family
 * admits — a conditional over a type parameter TypeScript cannot
 * resolve inside the helper, so the assertion lives here, once, the
 * `ColumnDefinition.retype` precedent.
 */
export class LensCast
{
    public static narrow<Lensed>(expression: AnyExpression): Lensed
    {
        return expression as unknown as Lensed;
    }
}
