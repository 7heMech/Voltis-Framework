import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import type { TextExpression } from "@voltis/modules/Database/Query/Expressions/TextExpression";
import type { TsVectorExpression } from "@voltis/modules/Database/Query/Expressions/TsVectorExpression";

/** The text family's operators. Pattern operators bind their pattern; nothing is spliced. */
export interface TextOperators<Refs extends string>
{
    like<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    notLike<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    ilike<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    notIlike<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    startsWith(prefix: string): BooleanExpression<Refs>;
    endsWith(suffix: string): BooleanExpression<Refs>;
    contains(fragment: string): BooleanExpression<Refs>;
    regex<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    iregex<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
    lower(): TextExpression<string, Refs>;
    upper(): TextExpression<string, Refs>;
    length(): NumericExpression<number, Refs>;
    trim(): TextExpression<string, Refs>;
    concat<OtherRefs extends string = never>(other: Comparand<string, OtherRefs>): TextExpression<string, Refs | OtherRefs>;
    toTsVector(configuration: string): TsVectorExpression<string, Refs>;
}
