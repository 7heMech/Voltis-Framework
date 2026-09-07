import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";

/** Ordering comparisons — numeric and temporal families; text deliberately has none. */
export interface OrderedOperators<Refs extends string, Type>
{
    gt<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    gte<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    lt<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    lte<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    between<OtherRefs extends string = never>(low: Comparand<Type, OtherRefs>, high: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    notBetween<OtherRefs extends string = never>(low: Comparand<Type, OtherRefs>, high: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
}
