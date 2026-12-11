import type { Comparand } from "#voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";

/**
 * pgvector's four distances, each a numeric expression usable in
 * `where` and `orderBy`; every one is "smaller is closer", inner
 * product included (it is the raw negative form).
 */
export interface VectorOperators<Refs extends string>
{
    l2Distance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>;
    cosineDistance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>;
    innerProductDistance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>;
    l1Distance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>;
    dimensions(): NumericExpression<number, Refs>;
}
