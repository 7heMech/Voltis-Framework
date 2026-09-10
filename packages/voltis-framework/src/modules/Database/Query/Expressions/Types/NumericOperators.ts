import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";

/** Arithmetic on the numeric family; every result is numeric again, so operators chain. No operand takes `null`: a computation against unknown yields null for every row — `coalesce()` the operand instead. */
export interface NumericOperators<Refs extends string, Type>
{
    plus<OtherRefs extends string = never>(amount: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    minus<OtherRefs extends string = never>(amount: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    times<OtherRefs extends string = never>(factor: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    dividedBy<OtherRefs extends string = never>(divisor: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    modulo<OtherRefs extends string = never>(divisor: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    abs(): NumericExpression<Type, Refs>;
    /** To the nearest integer — the server answers in the receiver's own type. */
    round(): NumericExpression<Type, Refs>;
    /** To a number of decimal places — `numeric` alone offers it, so the result is a numeric STRING. */
    round(decimalPlaces: number): NumericExpression<string, Refs>;
    negate(): NumericExpression<Type, Refs>;
}
