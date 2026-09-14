import type { BooleanExpression, OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { SingleColumnQuery } from "@voltis/modules/Database/Query/Expressions/Types/SingleColumnQuery";

/**
 * The operators common to every column reference and expression. `eq`
 * and `ne` take no `null`: `= null` is unknown for every row, so the
 * comparison would silently match nothing — `isNull()` / `isNotNull()`
 * ask that question, and `isDistinctFrom` / `isNotDistinctFrom` are
 * the null-safe comparisons that do accept it.
 */
export interface EqualityOperators<Refs extends string, Type>
{
    eq<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    ne<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    in<OtherRefs extends string = never>(values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    notIn<OtherRefs extends string = never>(values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    isDistinctFrom<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs> | null): BooleanExpression<Refs | OtherRefs>;
    isNotDistinctFrom<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs> | null): BooleanExpression<Refs | OtherRefs>;
    asc(): OrderExpression<Refs>;
    desc(): OrderExpression<Refs>;
}
