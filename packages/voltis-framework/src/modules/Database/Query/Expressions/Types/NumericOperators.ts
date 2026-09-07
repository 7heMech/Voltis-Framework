import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";

/** Arithmetic on the numeric family; every result is numeric again, so operators chain. */
export interface NumericOperators<Refs extends string, Type>
{
    plus<OtherRefs extends string = never>(amount: Comparand<Type, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    minus<OtherRefs extends string = never>(amount: Comparand<Type, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    times<OtherRefs extends string = never>(factor: Comparand<Type, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    dividedBy<OtherRefs extends string = never>(divisor: Comparand<Type, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    modulo<OtherRefs extends string = never>(divisor: Comparand<Type, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>;
    abs(): NumericExpression<Type, Refs>;
    round(decimalPlaces?: number): NumericExpression<Type, Refs>;
    negate(): NumericExpression<Type, Refs>;
}
