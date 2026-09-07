import type { BooleanExpression, OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { SingleColumnQuery } from "@voltis/modules/Database/Query/Expressions/Types/SingleColumnQuery";

/** The operators common to every column reference and expression. */
export interface EqualityOperators<Refs extends string, Type>
{
    eq<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    ne<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    in<OtherRefs extends string = never>(values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    notIn<OtherRefs extends string = never>(values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    isDistinctFrom<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs> | null): BooleanExpression<Refs | OtherRefs>;
    isNotDistinctFrom<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs> | null): BooleanExpression<Refs | OtherRefs>;
    asc(): OrderExpression<Refs>;
    desc(): OrderExpression<Refs>;
}
