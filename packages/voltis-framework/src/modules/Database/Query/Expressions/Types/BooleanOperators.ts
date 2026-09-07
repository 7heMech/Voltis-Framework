import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** The boolean family's operators — the combinators plus the three-valued tests. */
export interface BooleanOperators<Refs extends string>
{
    and<OtherRefs extends string = never>(other: BooleanExpression<OtherRefs, boolean>): BooleanExpression<Refs | OtherRefs>;
    or<OtherRefs extends string = never>(other: BooleanExpression<OtherRefs, boolean>): BooleanExpression<Refs | OtherRefs>;
    not(): BooleanExpression<Refs>;
    isTrue(): BooleanExpression<Refs>;
    isFalse(): BooleanExpression<Refs>;
}
