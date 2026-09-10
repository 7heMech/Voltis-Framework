import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";

/** Ordering comparisons — numeric and temporal families; text deliberately has none. None takes `null`: an unknown bound matches nothing. */
export interface OrderedOperators<Refs extends string, Type>
{
    gt<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    gte<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    lt<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    lte<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    between<OtherRefs extends string = never>(low: Comparand<NonNullable<Type>, OtherRefs>, high: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    notBetween<OtherRefs extends string = never>(low: Comparand<NonNullable<Type>, OtherRefs>, high: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
}
